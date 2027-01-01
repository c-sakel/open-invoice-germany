/**
 * Bankumsaetze zuordnen: bestaetigen (auch aufgeteilt), eindeutige Vorschlaege sammelhaft bestaetigen,
 * ignorieren, wieder oeffnen und Zuordnungen per Gegenbuchung zuruecknehmen.
 * Gebucht wird ausschliesslich ueber recordPaymentWithinTx / reversePaymentWithinTx (GoBD); es gibt
 * kein automatisches Buchen und einen Ueberschuss wird nie als Zahlung gebucht.
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow, lockRows } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { logActivity } from "@/domain/activity/log";
import { NotFoundError } from "@/domain/errors";
import { describeError } from "@/lib/safe-error";
import { kickPaymentRules } from "@/domain/payment-rule/kick";
import { onPaymentChangedKu } from "@/domain/notifications/hooks";
import { cancelOpenAttemptsAfterCommit } from "@/domain/online-payment/cancel-open";
import { PaymentError, recordPaymentWithinTx, type PaymentCreatedBy } from "@/domain/invoice/payment";
import { reversePaymentWithinTx } from "@/domain/invoice/payment-reversal";
import { BANK_IGNORE_REASON_LABELS, bankConfirmInputSchema, bankConfirmUnambiguousInputSchema, bankIgnoreInputSchema, bankUndoInputSchema } from "@/schemas/bank";
import { BankAllocationError, BankConflictError, INVARIANT_TEXT } from "./errors";
import { appendChangeLog } from "@/domain/audit";
import { isAccountingEnabled } from "@/domain/accounting/incoming/read";
import { recordedLockWithinTx } from "./recorded";
import { bankIbanHash, suggestionsForPage } from "./suggest";
import { assertAllocationInvariantWithinTx } from "@/domain/accounting/bank/invariant";
import type { Prisma } from "@/generated/prisma/client";

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;
const REFERENCE_MAX = 140;
const UNAMBIGUOUS_MAX = 200;
/** Dauerhafte Abweichung (kein paralleler Zugriff): erneutes Versuchen hilft nicht. */
export { INVARIANT_TEXT } from "./errors";
/** Fester Text: Ignorieren bei eingeschalteter Buchhaltung ohne Grund-Code. */
export const IGNORE_REASON_REQUIRED_TEXT = "Bei eingeschalteter Buchhaltung ist ein Grund (Auswahl) und eine Begründung erforderlich.";
/** Fester Text: Gegenumsatz einer aktiven Umbuchung (R-E3). */
export const COUNTERPART_RESERVED_TEXT = "Der Umsatz ist Gegenumsatz einer Umbuchung und kann nur als deren Gegenseite zugeordnet werden.";
const BANK_TRANSACTION_ENTITY = "BANK_TRANSACTION";

export interface BankActionOptions {
  actor: string;
  createdBy: PaymentCreatedBy;
  now?: Date;
}

export interface BankTransactionView {
  id: string;
  status: string;
  direction: string;
  amountCents: number;
  allocatedCents: number;
  currency: string;
  bookingDate: Date;
  ignoredReason: string | null;
}

export const BANK_TX_VIEW_SELECT = {
  id: true,
  status: true,
  direction: true,
  amountCents: true,
  allocatedCents: true,
  currency: true,
  bookingDate: true,
  ignoredReason: true,
} as const;

export async function loadView(db: Prisma.TransactionClient, orgId: string, txId: string): Promise<BankTransactionView> {
  const row = await db.bankTransaction.findFirst({ where: { id: txId, orgId }, select: BANK_TX_VIEW_SELECT });
  if (!row) throw new NotFoundError("Bankumsatz nicht gefunden.");
  return row;
}

export interface ConfirmResult {
  transaction: BankTransactionView;
  payments: Array<{ invoiceId: string; paymentId: string; skontoPaymentId?: string }>;
}

export async function confirmBankMatch(orgId: string, txId: string, raw: unknown, opts: BankActionOptions): Promise<ConfirmResult> {
  const result = await confirmBankMatchWithoutKu(orgId, txId, raw, opts);
  await onPaymentChangedKu(orgId, opts.now);
  return result;
}

/** Wie `confirmBankMatch`, aber ohne Umsatzgrenzen-Pruefung; der Aufrufer ruft sie einmal selbst auf (Sammelbestaetigung). */
async function confirmBankMatchWithoutKu(orgId: string, txId: string, raw: unknown, opts: BankActionOptions): Promise<ConfirmResult> {
  const result = await confirmBankMatchInTx(orgId, txId, raw, opts);
  // Nach dem Commit: faellige Regel-Laeufe anstossen (Fehler beruehren die Buchung nie).
  kickPaymentRules(orgId);
  for (const pay of result.payments) cancelOpenAttemptsAfterCommit(orgId, pay.invoiceId);
  return result;
}

async function confirmBankMatchInTx(orgId: string, txId: string, raw: unknown, opts: BankActionOptions): Promise<ConfirmResult> {
  const input = bankConfirmInputSchema.parse(raw);
  const now = opts.now ?? new Date();
  const invoiceIds = input.allocations.map((a) => a.invoiceId);
  if (new Set(invoiceIds).size !== invoiceIds.length) throw new BankAllocationError("Jede Rechnung darf nur einmal zugeordnet werden.");

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      // Sperrreihenfolge: Org -> Umsatz -> Rechnungen (sortiert).
      await lockOrganization(tx, orgId);
      await lockRow(tx, "BankTransaction", txId, orgId);
      await lockRows(tx, orgId, invoiceIds.map((id) => ({ table: "Invoice" as const, id })));

      const bankTx = await tx.bankTransaction.findFirst({
        where: { id: txId, orgId },
        select: { id: true, status: true, direction: true, kind: true, amountCents: true, allocatedCents: true, currency: true, bookingDate: true, remittance: true, counterpartyIban: true },
      });
      if (!bankTx) throw new NotFoundError("Bankumsatz nicht gefunden.");
      if (bankTx.allocatedCents !== input.expectedAllocatedCents) throw new BankConflictError();
      if (bankTx.direction !== "CRDT") throw new BankAllocationError("Nur Gutschriften können Rechnungen zugeordnet werden.");
      // Rueckgabe einer eigenen Zahlung ist keine Kundenzahlung (Zuordnung nur als Umbuchung).
      if (bankTx.kind !== "REGULAR") throw new BankAllocationError("Die Rückgabe einer eigenen Zahlung kann keiner Rechnung zugeordnet werden.");
      if (bankTx.status !== "OPEN" && bankTx.status !== "PARTIAL") {
        throw new BankAllocationError("Dieser Umsatz kann nicht zugeordnet werden (Status " + bankTx.status + ").");
      }
      // Gegenumsatz einer aktiven Umbuchung (R-E3): nie einer Rechnung zuordnen, sonst bliebe der Geldtransit offen.
      if (await isReservedCounterpart(tx, orgId, txId)) throw new BankAllocationError(COUNTERPART_RESERVED_TEXT);
      const recorded = await recordedLockWithinTx(tx, orgId, txId);
      if (recorded !== null) throw new BankAllocationError(recorded);

      const invoices = await tx.invoice.findMany({ where: { id: { in: invoiceIds }, orgId }, select: { id: true, currency: true, customerId: true } });
      if (invoices.length !== invoiceIds.length) throw new NotFoundError("Rechnung nicht gefunden.");
      const byId = new Map(invoices.map((i) => [i.id, i]));
      for (const i of invoices) {
        if (i.currency !== bankTx.currency) throw new BankAllocationError("Währung von Umsatz und Rechnung stimmen nicht überein.");
      }

      const sum = input.allocations.reduce((s, a) => s + a.amountCents, 0);
      const rest = bankTx.amountCents - bankTx.allocatedCents;
      if (sum > rest) throw new BankAllocationError(`Die Zuordnung (${sum} Cent) übersteigt den freien Betrag des Umsatzes (${rest} Cent).`);

      let n = await tx.bankMatch.count({ where: { orgId, transactionId: txId, kind: "PAYMENT" } });
      const reference = bankTx.remittance.trim().slice(0, REFERENCE_MAX) || undefined;
      const payments: ConfirmResult["payments"] = [];

      for (const a of input.allocations) {
        n += 1;
        const res = await recordPaymentWithinTx(
          tx,
          a.invoiceId,
          {
            amountCents: a.amountCents,
            method: "TRANSFER",
            paidAt: bankTx.bookingDate,
            ...(reference ? { reference } : {}),
            applySkonto: a.applySkonto === true,
            isSkonto: false,
            note: "Bankabgleich",
          },
          { orgId, actor: opts.actor, createdBy: opts.createdBy, now, provider: "BANK", providerPaymentId: `${txId}:${n}` },
        );
        await tx.bankMatch.create({
          data: { orgId, transactionId: txId, invoiceId: a.invoiceId, paymentId: res.recorded.id, amountCents: a.amountCents, kind: "PAYMENT", confirmedBy: opts.actor, confirmedAt: now },
          select: { id: true },
        });
        if (res.skontoPayment) {
          await tx.bankMatch.create({
            data: { orgId, transactionId: txId, invoiceId: a.invoiceId, paymentId: res.skontoPayment.id, amountCents: res.skontoPayment.amountCents, kind: "SKONTO", confirmedBy: opts.actor, confirmedAt: now },
            select: { id: true },
          });
        }
        payments.push({ invoiceId: a.invoiceId, paymentId: res.recorded.id, ...(res.skontoPayment ? { skontoPaymentId: res.skontoPayment.id } : {}) });
      }

      const allocated = bankTx.allocatedCents + sum;
      const upd = await tx.bankTransaction.updateMany({
        where: { id: txId, orgId, allocatedCents: input.expectedAllocatedCents },
        data: { allocatedCents: allocated, status: allocated >= bankTx.amountCents ? "MATCHED" : "PARTIAL" },
      });
      if (upd.count === 0) throw new BankConflictError();
      await assertAllocationInvariantWithinTx(tx, orgId, txId, () => new BankConflictError(INVARIANT_TEXT));

      const hash = bankIbanHash(bankTx.counterpartyIban);
      const firstInvoice = byId.get(input.allocations[0]!.invoiceId);
      if (hash && firstInvoice) {
        await tx.bankCounterpartyHint.upsert({
          where: { orgId_ibanHash: { orgId, ibanHash: hash } },
          create: { orgId, ibanHash: hash, customerId: firstInvoice.customerId, lastUsedAt: now },
          update: { customerId: firstInvoice.customerId, lastUsedAt: now, useCount: { increment: 1 } },
          select: { id: true },
        });
      }

      await appendChangeLog(tx, {
        orgId,
        entity: BANK_TRANSACTION_ENTITY,
        entityId: txId,
        action: "ASSIGN",
        actor: opts.actor,
        at: now,
        diff: {
          targets: payments.map((p) => ({ invoiceId: p.invoiceId, paymentId: p.paymentId })),
          amountsCents: input.allocations.map((a) => a.amountCents),
          allocatedCents: { from: bankTx.allocatedCents, to: allocated },
          status: { from: bankTx.status, to: allocated >= bankTx.amountCents ? "MATCHED" : "PARTIAL" },
        },
      });
      await logActivity(tx, {
        orgId,
        entityType: "BANK_TRANSACTION",
        entityId: txId,
        type: "BANK_MATCH_CONFIRMED",
        actor: opts.actor,
        at: now,
        data: { invoiceIds, amountsCents: input.allocations.map((a) => a.amountCents), allocatedCents: allocated },
      });
      return { transaction: await loadView(tx, orgId, txId), payments };
    }, TX_OPTIONS),
  );
}

function skipReason(e: unknown): string {
  if (e instanceof BankConflictError || e instanceof BankAllocationError || e instanceof PaymentError || e instanceof NotFoundError) return e.message;
  console.error("Bankabgleich: Buchung fehlgeschlagen", describeError(e));
  return "Buchung fehlgeschlagen.";
}

export async function confirmUnambiguous(
  orgId: string,
  raw: unknown,
  opts: BankActionOptions,
): Promise<{ confirmed: number; skipped: Array<{ transactionId: string; reason: string }>; truncated: boolean; remaining: number }> {
  const input = bankConfirmUnambiguousInputSchema.parse(raw ?? {});
  const explicit = input.transactionIds ? [...new Set(input.transactionIds)] : null;
  const where = { orgId, status: "OPEN", direction: "CRDT", ...(explicit ? { id: { in: explicit } } : {}) };
  const fetched = await dbInternal.bankTransaction.findMany({
    where,
    select: { id: true, allocatedCents: true },
    orderBy: [{ bookingDate: "asc" }, { id: "asc" }],
    take: UNAMBIGUOUS_MAX + 1,
  });
  const truncated = fetched.length > UNAMBIGUOUS_MAX;
  const rows = fetched.slice(0, UNAMBIGUOUS_MAX);
  const remaining = truncated ? Math.max(0, (await dbInternal.bankTransaction.count({ where })) - rows.length) : 0;
  const skipped: Array<{ transactionId: string; reason: string }> = [];
  if (explicit) {
    const found = new Set(rows.map((r) => r.id));
    for (const id of explicit) if (!found.has(id)) skipped.push({ transactionId: id, reason: "Umsatz ist nicht offen oder nicht zuordenbar." });
  }
  const suggestions = await suggestionsForPage(orgId, rows.map((r) => r.id));
  let confirmed = 0;
  for (const row of rows) {
    const sure = (suggestions.get(row.id) ?? []).filter((s) => s.confidence === "SICHER");
    const pick = sure.length === 1 ? sure[0]! : null;
    if (!pick) {
      if (explicit) skipped.push({ transactionId: row.id, reason: "Kein eindeutiger Vorschlag." });
      continue;
    }
    if (pick.allocations.some((a) => a.applySkonto)) {
      skipped.push({ transactionId: row.id, reason: "Skonto-Abzug nur einzeln mit Sicht bestätigen." });
      continue;
    }
    try {
      await confirmBankMatchWithoutKu(
        orgId,
        row.id,
        {
          allocations: pick.allocations.map((a) => ({ invoiceId: a.invoiceId, amountCents: a.amountCents, applySkonto: a.applySkonto })),
          expectedAllocatedCents: row.allocatedCents,
        },
        opts,
      );
      confirmed += 1;
    } catch (e) {
      skipped.push({ transactionId: row.id, reason: skipReason(e) });
    }
  }
  if (confirmed > 0) await onPaymentChangedKu(orgId, opts.now);
  return { confirmed, skipped, truncated, remaining };
}

/** Verweist eine aktive Bankzuordnung eines anderen Umsatzes auf diesen Umsatz als Gegenumsatz (Umbuchung)? */
async function isReservedCounterpart(tx: Prisma.TransactionClient, orgId: string, txId: string): Promise<boolean> {
  const hit = await tx.bankAssignment.findFirst({
    where: { orgId, kind: "ASSIGN", undoneBy: { is: null }, counterpartTransactionId: txId, transactionId: { not: txId } },
    select: { id: true },
  });
  return hit !== null;
}

/**
 * Ignorieren (bzw. Rückbuchung als erledigt markieren). Bei eingeschalteter Buchhaltung (R-E2) Pflicht: fester Grund-Code und
 * Freitext; der Grund steht in `ignoredReason` („<Grund>: <Freitext>“), im ChangeLog `BANK_TRANSACTION`/`IGNORE` und im
 * ActivityLog. Ein Gegenumsatz einer aktiven Umbuchung wird nicht ignoriert (R-E3). Ohne Buchhaltung Bestandsverhalten.
 */
export async function ignoreBankTransaction(orgId: string, txId: string, raw: unknown, opts: BankActionOptions): Promise<BankTransactionView> {
  const input = bankIgnoreInputSchema.parse(raw);
  const now = opts.now ?? new Date();
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await lockRow(tx, "BankTransaction", txId, orgId);
      const bankTx = await loadView(tx, orgId, txId);
      if (bankTx.status !== "OPEN" && bankTx.status !== "PARTIAL" && bankTx.status !== "RETURN") {
        throw new BankAllocationError("Nur offene, teilweise zugeordnete oder Rückbuchungs-Umsätze können ignoriert bzw. erledigt werden.");
      }
      const accounting = await isAccountingEnabled(tx, orgId);
      const status = bankTx.status === "RETURN" ? "RETURN_DONE" : "IGNORED";
      // Pflichtgrund nur fürs Ignorieren (der Umsatz bliebe ohne Buchung); eine erledigte Rückbuchung behält den Bestandsweg.
      if (accounting && status === "IGNORED" && input.reasonCode === undefined) throw new BankAllocationError(IGNORE_REASON_REQUIRED_TEXT);
      if (accounting && (await isReservedCounterpart(tx, orgId, txId))) throw new BankAllocationError(COUNTERPART_RESERVED_TEXT);
      const storedReason = accounting && input.reasonCode !== undefined ? `${BANK_IGNORE_REASON_LABELS[input.reasonCode]}: ${input.reason}` : input.reason;
      const upd = await tx.bankTransaction.updateMany({
        where: { id: txId, orgId, status: bankTx.status, allocatedCents: bankTx.allocatedCents },
        data: { status, ignoredReason: storedReason, ignoredBy: opts.actor, ignoredAt: now },
      });
      if (upd.count === 0) throw new BankConflictError();
      if (accounting) {
        await appendChangeLog(tx, {
          orgId,
          entity: BANK_TRANSACTION_ENTITY,
          entityId: txId,
          action: "IGNORE",
          actor: opts.actor,
          at: now,
          diff: { previousStatus: bankTx.status, status, reasonCode: input.reasonCode ?? null, reason: input.reason, allocatedCents: bankTx.allocatedCents },
        });
      }
      await logActivity(tx, {
        orgId,
        entityType: "BANK_TRANSACTION",
        entityId: txId,
        type: bankTx.status === "RETURN" ? "BANK_RETURN_DISMISSED" : "BANK_TRANSACTION_IGNORED",
        actor: opts.actor,
        at: now,
        data: { reason: input.reason, ...(input.reasonCode !== undefined ? { reasonCode: input.reasonCode } : {}), allocatedCents: bankTx.allocatedCents },
      });
      return loadView(tx, orgId, txId);
    }, TX_OPTIONS),
  );
}

export async function reopenBankTransaction(orgId: string, txId: string, opts: BankActionOptions): Promise<BankTransactionView> {
  const now = opts.now ?? new Date();
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await lockRow(tx, "BankTransaction", txId, orgId);
      const bankTx = await loadView(tx, orgId, txId);
      const dismissedReturn = bankTx.status === "RETURN_DONE" && bankTx.ignoredReason !== null;
      if (bankTx.status !== "IGNORED" && !dismissedReturn) {
        throw new BankAllocationError("Nur ignorierte oder als erledigt markierte Rückbuchungen können wieder geöffnet werden.");
      }
      if (bankTx.allocatedCents !== 0) throw new BankAllocationError("Der Umsatz ist teilweise zugeordnet; zuerst die Zuordnung zurücknehmen.");
      const upd = await tx.bankTransaction.updateMany({
        where: { id: txId, orgId, status: bankTx.status, allocatedCents: 0 },
        data: { status: dismissedReturn ? "RETURN" : "OPEN", ignoredReason: null, ignoredBy: null, ignoredAt: null },
      });
      if (upd.count === 0) throw new BankConflictError();
      if (await isAccountingEnabled(tx, orgId)) {
        await appendChangeLog(tx, {
          orgId,
          entity: BANK_TRANSACTION_ENTITY,
          entityId: txId,
          action: "REOPEN",
          actor: opts.actor,
          at: now,
          diff: { previousStatus: bankTx.status, status: dismissedReturn ? "RETURN" : "OPEN" },
        });
      }
      await logActivity(tx, {
        orgId,
        entityType: "BANK_TRANSACTION",
        entityId: txId,
        type: "BANK_TRANSACTION_REOPENED",
        actor: opts.actor,
        at: now,
        data: {},
      });
      return loadView(tx, orgId, txId);
    }, TX_OPTIONS),
  );
}

export async function undoBankMatch(orgId: string, txId: string, raw: unknown, opts: BankActionOptions): Promise<BankTransactionView> {
  const input = bankUndoInputSchema.parse(raw);
  const now = opts.now ?? new Date();
  const done = await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await lockRow(tx, "BankTransaction", txId, orgId);
      const bankTx = await tx.bankTransaction.findFirst({
        where: { id: txId, orgId },
        select: { id: true, status: true, direction: true, allocatedCents: true },
      });
      if (!bankTx) throw new NotFoundError("Bankumsatz nicht gefunden.");
      // BankMatch hat keinen Fremdschluessel auf die Organisation: Org und Umsatz werden explizit geprueft.
      const match = await tx.bankMatch.findFirst({
        where: { id: input.matchId, orgId, transactionId: txId, kind: "PAYMENT" },
        select: { id: true, invoiceId: true, paymentId: true, amountCents: true },
      });
      if (!match || !match.paymentId) throw new NotFoundError("Zuordnung nicht gefunden.");
      if (bankTx.direction !== "CRDT" || !["OPEN", "PARTIAL", "MATCHED", "IGNORED"].includes(bankTx.status)) {
        throw new BankAllocationError("Die Zuordnung dieses Umsatzes kann nicht zurückgenommen werden.");
      }
      // Rest der Zahlung (nach manuellen Teil-Gegenbuchungen): ist er 0, wurde die Zuordnung schon zurueckgenommen.
      const payment = await tx.payment.findUnique({ where: { id: match.paymentId }, select: { amountCents: true, paidAt: true } });
      const reversedAgg = await tx.payment.aggregate({ where: { reversesPaymentId: match.paymentId, kind: "REVERSAL" }, _sum: { amountCents: true } });
      if (!payment || payment.amountCents + (reversedAgg._sum.amountCents ?? 0) <= 0) throw new BankConflictError("Diese Zuordnung wurde bereits zurückgenommen.");

      // reversePaymentWithinTx schreibt Umsatz (allocatedCents/Status) und UNDO-Eintrag fort. Eine Fehlzuordnung wird im
      // Zeitraum der urspruenglichen Zahlung neutralisiert (Datum der Zahlung), nicht im Monat der Korrektur.
      const reversed = await reversePaymentWithinTx(tx, match.paymentId, { reason: input.reason }, { actor: opts.actor, orgId, now, createdBy: opts.createdBy, reversedAt: payment.paidAt });
      await assertAllocationInvariantWithinTx(tx, orgId, txId, () => new BankConflictError(INVARIANT_TEXT));
      await logActivity(tx, {
        orgId,
        entityType: "BANK_TRANSACTION",
        entityId: txId,
        type: "BANK_MATCH_UNDONE",
        actor: opts.actor,
        at: now,
        data: { matchId: match.id, invoiceId: match.invoiceId, amountCents: -reversed.reversal.amountCents, reason: input.reason },
      });
      return { view: await loadView(tx, orgId, txId), reversed, paymentId: match.paymentId };
    }, TX_OPTIONS),
  );
  try {
    await logActivity(dbInternal, {
      orgId,
      entityType: "INVOICE",
      entityId: done.reversed.invoiceId,
      type: "PAYMENT_REVERSED",
      actor: opts.actor,
      at: now,
      data: { paymentId: done.paymentId, amountCents: done.reversed.totalDelta, reason: input.reason, status: done.reversed.invoiceStatus },
    });
  } catch (e) {
    console.error("undoBankMatch: Aktivitätsprotokoll fehlgeschlagen", e);
  }
  // Nach dem Commit: Umsatzgrenzen neu auswerten (die Rueckbuchung zaehlt im Jahr der Ursprungszahlung; reversedAt = paidAt).
  await onPaymentChangedKu(orgId, opts.now);
  return done.view;
}
