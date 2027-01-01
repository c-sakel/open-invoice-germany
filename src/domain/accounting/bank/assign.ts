/**
 * Bankzuordnung (Schreibpfad, GoBD, Geld): Bankumsatz einem oder mehreren Zielen zuordnen und Zuordnungen per Storno
 * zurücknehmen. Je Zuordnung genau eine Geldbuchung (A5); Rechnungen laufen weiter über den Bankabgleich (`confirm.ts`).
 *
 * `assignBankTransaction` (eine Transaktion, Ketten-Retry): Org-Sperre -> Umsatz -> Gegenumsätze/Belege/Kassen sortiert (D12);
 * Buchhaltung eingeschaltet; Umsatz der Firma (sonst 404), Status OPEN|PARTIAL, EUR, `expectedAllocatedCents` gleich
 * (`BANK_CONFLICT`), Summe ≤ Rest (`BANK_OVERALLOCATION`); Geldkonto der IBAN (`MONEY_ACCOUNT_MISSING`, nie geraten);
 * Buchungsdatum = Buchungstag (Berlin) über die Buchbarkeitsprüfung (`PERIOD_CLOSED`, `BEFORE_START`). Je Zeile
 * Id = SHA-256(orgId:Schlüssel:Index) -> Ziel-Handler -> `BankAssignment` mit `journalEntryId`; Rest/Status per bedingtem
 * Update; Invariante; ChangeLog `BANK_TRANSACTION`/`ASSIGN` (Ids, Ziele, Beträge, Kategorien — nie Verwendungszweck oder
 * IBAN) und ActivityLog. Wiederholung mit gleichem Schlüssel: gleicher Inhalt -> `replayed`, abweichend -> `IDEMPOTENCY_CONFLICT`.
 *
 * Besteht der Aufruf nur aus Zahlungen zu Einnahmen ohne eigene Rechnung (`INCOME_PAYMENT`), geht er auch ohne Buchhaltung und
 * ohne Geldkonto: gebucht wird danach über die Buchungsaufgabe der Zahlung (fehlt etwas, steht sie in „Buchungen klären“).
 *
 * `undoBankAssignment`: aktive Zuordnung der Firma am Umsatz (sonst 404; schon zurückgenommen -> `ASSIGNMENT_STATE`),
 * Rücknahme über den Handler (Storno, Datum nach Spec 3.7), UNDO-Zeile mit `refAssignmentId` und `journalEntryId` = Storno,
 * Rest/Status neu, Invariante, ChangeLog `UNDO` mit Grund. Schreiben nur über den Transaktions-Client von `dbInternal`.
 */
import { createHash } from "node:crypto";
import { ZodError } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow, lockRows } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { NotFoundError } from "@/domain/errors";
import type { PaymentCreatedBy } from "@/domain/invoice/payment";
import { bankAssignSchema, bankUndoAssignmentSchema, type BankAssignInput, type BankAssignmentLineInput } from "@/schemas/bank-accounting";
import { AccountingError } from "../errors";
import { assertBookableWithinTx } from "../journal/bookable";
import { journalText, type Taxation } from "../posting/journal-common";
import { planDay, type BankDirection } from "../posting/bank";
import { runIncomePosting } from "@/domain/income/posting";
import { recordedLockWithinTx } from "@/domain/bank/recorded";
import { resolveBankMoneyAccount } from "./money-accounts";
import { assertAllocationInvariantWithinTx } from "./invariant";
import { assertCounterpartReservationWithinTx, withAssetHintsWithinTx } from "./targets/category";
import type { AssetHint } from "../posting/asset";
import {
  ASSIGNMENT_ROW_SELECT,
  handlerForLine,
  handlerForTarget,
  mergeLocks,
  type AssignBankTx,
  type AssignContext,
  type AssignmentRow,
  type LockSet,
  type Tx,
  type UndoContext,
} from "./assign-targets";

export const BANK_TRANSACTION_ENTITY = "BANK_TRANSACTION";
const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;
const TX_NOT_FOUND = "Bankumsatz nicht gefunden.";
const ASSIGNMENT_NOT_FOUND = "Zuordnung nicht gefunden.";
const DEFAULT_TEXT = "Bankumsatz";

export interface BankAssignOptions {
  now?: Date;
  /** Kanal des Aufrufs (Oberfläche, REST, MCP, Automatik); Protokoll. */
  createdBy: PaymentCreatedBy;
  /**
   * Zusätzlicher Schritt in derselben Transaktion nach einer neuen Zuordnung (nicht bei Wiederholung), z. B. Prüfung und
   * Trefferprotokoll der Autobuchung. Wirft er, rollt die ganze Zuordnung zurück.
   */
  afterAssignWithinTx?: (tx: Tx, assignments: readonly AssignedLine[]) => Promise<void>;
  /**
   * Schritt in derselben Transaktion vor der Zuordnung, nach Sperren und Pruefung des Umsatzes (nicht bei Wiederholung), z. B.
   * die Kontierung des Belegs speichern. Wirft er oder scheitert die Zuordnung, bleibt nichts davon stehen.
   */
  prepareWithinTx?: (tx: Tx) => Promise<void>;
}

export interface BankUndoOptions {
  now?: Date;
}

export interface AssignTransactionView {
  id: string;
  status: string;
  direction: string;
  kind: string;
  amountCents: number;
  allocatedCents: number;
  restCents: number;
  currency: string;
  bookingDate: Date;
}

export interface AssignedLine {
  id: string;
  target: string;
  amountCents: number;
  categoryKey: string | null;
  taxCode: string | null;
  journalEntryId: string | null;
  counterpartTransactionId: string | null;
  /** Nur bei Anlagenkauf (D8 Plan 24d): Hinweis „Anlagegut anlegen“ mit den Buchungszeilen ohne Anlagegut. */
  hint?: AssetHint;
}

export interface BankAssignResult {
  transaction: AssignTransactionView;
  assignments: AssignedLine[];
  /** true: gleiche Idempotenz-Id mit gleichem Inhalt schon verbucht, nichts neu geschrieben. */
  replayed: boolean;
}

export interface BankUndoResult {
  transaction: AssignTransactionView;
  undoAssignmentId: string;
  reversedAssignmentId: string;
  reversalEntryId: string | null;
  bookingDate: Date | null;
  /** Storno-Datum wegen geschlossener Periode verschoben. */
  shifted: boolean;
  replayed: boolean;
}

/**
 * Id einer Zuordnung aus Firma, Idempotenz-Id und Index: SHA-256 über `<orgId>:<key>:<index>`, die ersten 128 Bit im
 * UUID-Format. Deterministisch je Firma, ohne Bezug zwischen Firmen (Muster `paymentIdFor`).
 */
export function assignmentIdFor(orgId: string, idempotencyKey: string, index: number): string {
  const h = createHash("sha256").update(`${orgId}:${idempotencyKey}:${index}`, "utf8").digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function parseOrValidation<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ZodError) throw new AccountingError("VALIDATION");
    throw e;
  }
}

function cleanActor(actor: string): string {
  const a = typeof actor === "string" ? actor.trim() : "";
  if (a.length === 0 || a.length > 200) throw new AccountingError("VALIDATION");
  return a;
}

function checkedNow(now: Date | undefined): Date {
  const n = now ?? new Date();
  if (!(n instanceof Date) || Number.isNaN(n.getTime())) throw new AccountingError("VALIDATION");
  return n;
}

function checkedTxId(txId: string): string {
  if (typeof txId !== "string" || txId.length === 0 || txId.length > 64) throw new NotFoundError(TX_NOT_FOUND);
  return txId;
}

async function assertEnabledWithinTx(tx: Tx, orgId: string): Promise<void> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true } });
  if (!s || s.setupCompletedAt === null) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
}

const BANK_TX_SELECT = {
  id: true,
  status: true,
  direction: true,
  kind: true,
  amountCents: true,
  allocatedCents: true,
  currency: true,
  bookingDate: true,
  accountIban: true,
  counterpartyName: true,
} as const satisfies Prisma.BankTransactionSelect;

type BankTxRow = Prisma.BankTransactionGetPayload<{ select: typeof BANK_TX_SELECT }>;

async function loadBankTx(tx: Tx, orgId: string, txId: string): Promise<BankTxRow> {
  const row = await tx.bankTransaction.findFirst({ where: { id: txId, orgId }, select: BANK_TX_SELECT });
  if (!row) throw new NotFoundError(TX_NOT_FOUND);
  return row;
}

function directionOf(row: BankTxRow): BankDirection {
  if (row.direction === "DBIT" || row.direction === "CRDT") return row.direction;
  throw new AccountingError("BANK_TX_NOT_ASSIGNABLE");
}

function toAssignBankTx(row: BankTxRow): AssignBankTx {
  return {
    id: row.id,
    direction: directionOf(row),
    kind: row.kind,
    status: row.status,
    amountCents: row.amountCents,
    allocatedCents: row.allocatedCents,
    currency: row.currency,
    bookingDate: row.bookingDate,
    accountIban: row.accountIban,
  };
}

async function loadView(tx: Tx, orgId: string, txId: string): Promise<AssignTransactionView> {
  const r = await tx.bankTransaction.findFirst({
    where: { id: txId, orgId },
    select: { id: true, status: true, direction: true, kind: true, amountCents: true, allocatedCents: true, currency: true, bookingDate: true },
  });
  if (!r) throw new NotFoundError(TX_NOT_FOUND);
  return { ...r, restCents: r.amountCents - r.allocatedCents };
}

function toAssignedLine(r: AssignmentRow): AssignedLine {
  return {
    id: r.id,
    target: r.target,
    amountCents: r.amountCents,
    categoryKey: r.categoryKey,
    taxCode: r.taxCode,
    journalEntryId: r.journalEntryId,
    counterpartTransactionId: r.counterpartTransactionId,
  };
}

/** Nur Umbuchungen zwischen eigenen Konten (kein Erlös, keine Zahlung)? */
async function onlyTransfers(tx: Tx, orgId: string, lines: readonly BankAssignmentLineInput[]): Promise<boolean> {
  const keys = lines.flatMap((l) => (l.target === "CATEGORY" ? [l.categoryKey] : []));
  if (keys.length !== lines.length) return false;
  return (await tx.bookingCategory.count({ where: { orgId, key: { in: keys }, direction: { not: "TRANSFER" } } })) === 0;
}

/** Status nach einer Änderung des zugeordneten Betrags (ignorierte Umsätze bleiben ignoriert, wie im Bankabgleich). */
function statusAfter(previous: string, allocated: number, amount: number): string {
  if (previous === "IGNORED") return "IGNORED";
  if (allocated <= 0) return "OPEN";
  return allocated >= amount ? "MATCHED" : "PARTIAL";
}

/**
 * Sperrt die zusätzlichen Zeilen in der Reihenfolge D12 (Umsätze, Eingangsbelege, Kassenbücher; je Art sortiert).
 * Umsätze: eigener Umsatz und Gegenumsätze gemeinsam nach Id aufsteigend (zwei Umbuchungen eines Paares sperren in
 * derselben Reihenfolge); ein bereits gesperrter Umsatz wird in derselben Transaktion ohne Wirkung erneut gesperrt.
 */
async function lockTargets(tx: Tx, orgId: string, ownTxId: string, sets: readonly LockSet[]): Promise<void> {
  const m = mergeLocks(sets, ownTxId);
  await lockRows(tx, orgId, [ownTxId, ...m.bankTransactions].map((id) => ({ table: "BankTransaction" as const, id })));
  await lockRows(tx, orgId, m.incomingInvoices.map((id) => ({ table: "IncomingInvoice" as const, id })));
  await lockRows(tx, orgId, m.cashBooks.map((id) => ({ table: "CashBook" as const, id })));
  await lockRows(tx, orgId, m.externalIncomes.map((id) => ({ table: "ExternalIncome" as const, id })));
}

/**
 * Wiederholung: Gibt es Zuordnungen mit den abgeleiteten Ids, müssen alle Zeilen (und nicht mehr) gleich sein — Umsatz,
 * Ziel, Betrag, Text und die Ziel-Felder (Handler). null = Schlüssel frei.
 */
async function replayAssign(
  tx: Tx,
  ctx: { orgId: string; actor: string; now: Date; bankTx: AssignBankTx },
  input: BankAssignInput,
  ids: readonly string[],
  extraId: string,
  inputText: string | null,
): Promise<AssignedLine[] | null> {
  const rows = await tx.bankAssignment.findMany({ where: { orgId: ctx.orgId, id: { in: [...ids, extraId] } }, select: ASSIGNMENT_ROW_SELECT });
  if (rows.length === 0) return null;
  const byId = new Map(rows.map((r) => [r.id, r]));
  if (byId.has(extraId)) throw new AccountingError("IDEMPOTENCY_CONFLICT");
  const out: AssignedLine[] = [];
  for (let i = 0; i < input.assignments.length; i++) {
    const line: BankAssignmentLineInput = input.assignments[i]!;
    const row = byId.get(ids[i]!);
    if (!row || row.kind !== "ASSIGN" || row.transactionId !== ctx.bankTx.id || row.target !== line.target || row.amountCents !== line.amountCents || row.text !== inputText) {
      throw new AccountingError("IDEMPOTENCY_CONFLICT");
    }
    if (!(await handlerForLine(line).sameAsStored({ tx, ...ctx }, line, row))) throw new AccountingError("IDEMPOTENCY_CONFLICT");
    out.push(toAssignedLine(row));
  }
  return out;
}

export async function assignBankTransaction(orgId: string, txId: string, raw: unknown, actor: string, options: BankAssignOptions): Promise<BankAssignResult> {
  const input = parseOrValidation(() => bankAssignSchema.parse(raw));
  const who = cleanActor(actor);
  const now = checkedNow(options.now);
  const id = checkedTxId(txId);
  const ids = input.assignments.map((_, i) => assignmentIdFor(orgId, input.idempotencyKey, i));
  const extraId = assignmentIdFor(orgId, input.idempotencyKey, input.assignments.length);
  const inputText = input.text !== undefined && input.text.length > 0 ? input.text : null;

  // Zahlungen zu Einnahmen buchen ueber ihre Aufgabe; alles andere braucht die eingeschaltete Buchhaltung.
  const incomeOnly = input.assignments.every((l) => l.target === "INCOME_PAYMENT");

  const result = await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx): Promise<BankAssignResult> => {
      await lockOrganization(tx, orgId);
      if (!incomeOnly) await assertEnabledWithinTx(tx, orgId);
      // Alle Zeilen vor dem ersten Lesen: Umsatz und Gegenumsätze nach Id aufsteigend, dann Belege und Kassen (D12).
      await lockTargets(tx, orgId, id, input.assignments.map((line) => handlerForLine(line).locks(line)));
      const row = await loadBankTx(tx, orgId, id);
      const bankTx = toAssignBankTx(row);

      const replay = await replayAssign(tx, { orgId, actor: who, now, bankTx }, input, ids, extraId, inputText);
      if (replay !== null) return { transaction: await loadView(tx, orgId, id), assignments: await withAssetHintsWithinTx(tx, orgId, replay), replayed: true };

      if (bankTx.status !== "OPEN" && bankTx.status !== "PARTIAL") throw new AccountingError("BANK_TX_NOT_ASSIGNABLE");
      if (bankTx.currency !== "EUR") throw new AccountingError("CURRENCY_UNSUPPORTED");
      if (bankTx.allocatedCents !== input.expectedAllocatedCents) throw new AccountingError("BANK_CONFLICT");
      const sum = input.assignments.reduce((s, a) => s + a.amountCents, 0);
      if (sum > bankTx.amountCents - bankTx.allocatedCents) throw new AccountingError("BANK_OVERALLOCATION");
      // Ein Gegenumsatz höchstens einmal je Aufruf.
      const counterparts = input.assignments.flatMap((l) => (l.target === "CATEGORY" && l.counterpartTransactionId !== undefined ? [l.counterpartTransactionId] : []));
      if (new Set(counterparts).size !== counterparts.length) throw new AccountingError("COUNTERPART_INVALID");
      // Gegenumsatz einer aktiven Umbuchung: nur deren Gegenseite (R-E3).
      for (const l of input.assignments) {
        await assertCounterpartReservationWithinTx(
          tx,
          orgId,
          id,
          l.target === "CATEGORY" ? { target: l.target, amountCents: l.amountCents, categoryKey: l.categoryKey, counterpartTransactionId: l.counterpartTransactionId } : { target: l.target, amountCents: l.amountCents },
        );
      }

      // Schon eingetragene Zahlung (Onlineshop, Zahlungsanbieter): nie ein zweites Mal buchen, nur umbuchen.
      if (!(await onlyTransfers(tx, orgId, input.assignments)) && (await recordedLockWithinTx(tx, orgId, id)) !== null) throw new AccountingError("ALREADY_RECORDED");

      if (options.prepareWithinTx) await options.prepareWithinTx(tx);
      const day = bankTx.bookingDate.toISOString().slice(0, 10);
      let moneyAccount = 0; // bei reinen Zahlungen zu Einnahmen unbenutzt
      let taxation: Taxation = "SOLL";
      if (!incomeOnly) {
        moneyAccount = await resolveBankMoneyAccount(tx, orgId, bankTx.accountIban);
        const bookable = await assertBookableWithinTx(tx, orgId, planDay(day), "POST", { now });
        const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: bookable.fiscalYear } }, select: { taxation: true } });
        taxation = fy?.taxation === "IST" ? "IST" : "SOLL";
      }
      const ctx: AssignContext = {
        tx,
        orgId,
        actor: who,
        now,
        createdBy: options.createdBy,
        bankTx,
        day,
        moneyAccount,
        taxation,
        text: journalText(inputText ?? row.counterpartyName?.trim() ?? "") || DEFAULT_TEXT,
        inputText,
      };

      const created: AssignedLine[] = [];
      for (let i = 0; i < input.assignments.length; i++) {
        const line: BankAssignmentLineInput = input.assignments[i]!;
        const assignmentId = ids[i]!;
        const handler = handlerForLine(line);
        const outcome = await handler.assign(ctx, line, assignmentId);
        const saved = await tx.bankAssignment.create({
          data: {
            id: assignmentId,
            orgId,
            transactionId: id,
            kind: "ASSIGN",
            target: line.target,
            amountCents: line.amountCents,
            categoryKey: outcome.categoryKey ?? null,
            taxCode: outcome.taxCode ?? null,
            incomingInvoiceId: outcome.incomingInvoiceId ?? null,
            incomingPaymentId: outcome.incomingPaymentId ?? null,
            incomeId: outcome.incomeId ?? null,
            incomePaymentId: outcome.incomePaymentId ?? null,
            journalEntryId: outcome.journalEntryId,
            counterpartTransactionId: outcome.counterpartTransactionId ?? null,
            ruleId: outcome.ruleId ?? null,
            text: inputText,
            createdBy: who,
          },
          select: ASSIGNMENT_ROW_SELECT,
        });
        if (handler.afterAssign) await handler.afterAssign(ctx, line, assignmentId, outcome);
        created.push(toAssignedLine(saved));
      }

      const allocated = bankTx.allocatedCents + sum;
      const status = statusAfter(bankTx.status, allocated, bankTx.amountCents);
      const upd = await tx.bankTransaction.updateMany({ where: { id, orgId, allocatedCents: input.expectedAllocatedCents, status: bankTx.status }, data: { allocatedCents: allocated, status } });
      if (upd.count === 0) throw new AccountingError("BANK_CONFLICT");
      await assertAllocationInvariantWithinTx(tx, orgId, id);

      const summary = {
        assignmentIds: created.map((c) => c.id),
        targets: created.map((c) => c.target),
        amountsCents: created.map((c) => c.amountCents),
        categoryKeys: created.map((c) => c.categoryKey),
        taxCodes: created.map((c) => c.taxCode),
        journalEntryIds: created.map((c) => c.journalEntryId),
        counterpartTransactionIds: created.map((c) => c.counterpartTransactionId),
      };
      await appendChangeLog(tx, {
        orgId,
        entity: BANK_TRANSACTION_ENTITY,
        entityId: id,
        action: "ASSIGN",
        actor: who,
        at: now,
        diff: { ...summary, bookingDate: day, allocatedCents: allocated, status, channel: options.createdBy },
      });
      await logActivity(tx, {
        orgId,
        entityType: "BANK_TRANSACTION",
        entityId: id,
        type: "BANK_MATCH_CONFIRMED",
        actor: who,
        at: now,
        data: { assignmentIds: summary.assignmentIds, targets: summary.targets, amountsCents: summary.amountsCents, allocatedCents: allocated },
      });
      if (options.afterAssignWithinTx) await options.afterAssignWithinTx(tx, created);
      return { transaction: await loadView(tx, orgId, id), assignments: await withAssetHintsWithinTx(tx, orgId, created), replayed: false };
    }, TX_OPTIONS),
  );
  // Zahlungs-Id = Zuordnungs-Id; Fehler bleiben an der Aufgabe.
  for (const a of result.assignments) if (a.target === "INCOME_PAYMENT") await runIncomePosting(orgId, "INCOME_PAYMENT", a.id, who, now);
  return result;
}

async function replayUndo(tx: Tx, orgId: string, txId: string, undoId: string, assignmentId: string, reason: string): Promise<BankUndoResult | null> {
  const row = await tx.bankAssignment.findFirst({
    where: { id: undoId, orgId },
    select: { kind: true, transactionId: true, refAssignmentId: true, reason: true, journalEntry: { select: { id: true, bookingDate: true, reversesEntry: { select: { bookingDate: true } } } } },
  });
  if (!row) return null;
  if (row.kind !== "UNDO" || row.transactionId !== txId || row.refAssignmentId !== assignmentId || row.reason !== reason) throw new AccountingError("IDEMPOTENCY_CONFLICT");
  const entry = row.journalEntry;
  return {
    transaction: await loadView(tx, orgId, txId),
    undoAssignmentId: undoId,
    reversedAssignmentId: assignmentId,
    reversalEntryId: entry?.id ?? null,
    bookingDate: entry?.bookingDate ?? null,
    shifted: entry !== null && entry.reversesEntry !== null && entry.bookingDate.getTime() !== entry.reversesEntry.bookingDate.getTime(),
    replayed: true,
  };
}

export async function undoBankAssignment(orgId: string, txId: string, raw: unknown, actor: string, options: BankUndoOptions = {}): Promise<BankUndoResult> {
  const input = parseOrValidation(() => bankUndoAssignmentSchema.parse(raw));
  const who = cleanActor(actor);
  const now = checkedNow(options.now);
  const id = checkedTxId(txId);
  const undoId = assignmentIdFor(orgId, input.idempotencyKey, 0);

  let incomePaymentId: string | null = null;
  const result = await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx): Promise<BankUndoResult> => {
      await lockOrganization(tx, orgId);
      const kindOf = await tx.bankAssignment.findFirst({ where: { id: input.assignmentId, orgId, transactionId: id }, select: { target: true, journalEntryId: true } });
      // Ohne Buchung zuruecknehmbar: Zahlung zu einer Einnahme und die Verbindung mit einer schon eingetragenen Zahlung.
      if (kindOf?.target !== "INCOME_PAYMENT" && !(kindOf?.target === "RECORDED" && kindOf.journalEntryId === null)) await assertEnabledWithinTx(tx, orgId);
      await lockRow(tx, "BankTransaction", id, orgId);
      const row = await loadBankTx(tx, orgId, id);

      const replay = await replayUndo(tx, orgId, id, undoId, input.assignmentId, input.reason);
      if (replay !== null) return replay;

      const assignment = await tx.bankAssignment.findFirst({
        where: { id: input.assignmentId, orgId, transactionId: id, kind: "ASSIGN" },
        select: { ...ASSIGNMENT_ROW_SELECT, undoneBy: { select: { id: true } } },
      });
      if (!assignment) throw new NotFoundError(ASSIGNMENT_NOT_FOUND);
      if (assignment.undoneBy !== null) throw new AccountingError("ASSIGNMENT_STATE");
      if (!["OPEN", "PARTIAL", "MATCHED", "IGNORED"].includes(row.status)) throw new AccountingError("ASSIGNMENT_STATE");
      const handler = handlerForTarget(assignment.target);
      if (handler === null) throw new AccountingError("ASSIGNMENT_STATE");

      await lockTargets(tx, orgId, id, [handler.undoLocks(assignment)]);
      const ctx: UndoContext = { tx, orgId, actor: who, now, bankTx: toAssignBankTx(row), reason: input.reason };
      const outcome = await handler.undo(ctx, assignment, undoId);
      await tx.bankAssignment.create({
        data: {
          id: undoId,
          orgId,
          transactionId: id,
          kind: "UNDO",
          target: assignment.target,
          amountCents: assignment.amountCents,
          categoryKey: assignment.categoryKey,
          taxCode: assignment.taxCode,
          incomingInvoiceId: assignment.incomingInvoiceId,
          incomingPaymentId: outcome.incomingPaymentId ?? null,
          incomeId: assignment.incomeId,
          incomePaymentId: outcome.incomePaymentId ?? null,
          journalEntryId: outcome.journalEntryId,
          refAssignmentId: assignment.id,
          recordedKey: assignment.recordedKey,
          reason: input.reason,
          createdBy: who,
        },
        select: { id: true },
      });
      incomePaymentId = outcome.incomePaymentId ?? null;
      if (handler.afterUndo) await handler.afterUndo(ctx, assignment, undoId, outcome);

      const allocated = row.allocatedCents - assignment.amountCents;
      if (allocated < 0) throw new AccountingError("BANK_CONFLICT");
      const status = statusAfter(row.status, allocated, row.amountCents);
      const upd = await tx.bankTransaction.updateMany({ where: { id, orgId, allocatedCents: row.allocatedCents, status: row.status }, data: { allocatedCents: allocated, status } });
      if (upd.count === 0) throw new AccountingError("BANK_CONFLICT");
      await assertAllocationInvariantWithinTx(tx, orgId, id);

      await appendChangeLog(tx, {
        orgId,
        entity: BANK_TRANSACTION_ENTITY,
        entityId: id,
        action: "UNDO",
        actor: who,
        at: now,
        diff: {
          assignmentId: assignment.id,
          undoAssignmentId: undoId,
          target: assignment.target,
          amountCents: assignment.amountCents,
          categoryKey: assignment.categoryKey,
          journalEntryId: assignment.journalEntryId,
          reversalEntryId: outcome.journalEntryId,
          bookingDate: berlinDateKey(outcome.bookingDate),
          shifted: outcome.shifted,
          allocatedCents: allocated,
          status,
          reason: input.reason,
          ...(outcome.changeLog ?? {}),
        },
      });
      await logActivity(tx, {
        orgId,
        entityType: "BANK_TRANSACTION",
        entityId: id,
        type: "BANK_MATCH_UNDONE",
        actor: who,
        at: now,
        data: { assignmentId: assignment.id, target: assignment.target, amountCents: assignment.amountCents, reason: input.reason },
      });
      return {
        transaction: await loadView(tx, orgId, id),
        undoAssignmentId: undoId,
        reversedAssignmentId: assignment.id,
        reversalEntryId: outcome.journalEntryId,
        bookingDate: outcome.bookingDate,
        shifted: outcome.shifted,
        replayed: false,
      };
    }, TX_OPTIONS),
  );
  if (incomePaymentId !== null) await runIncomePosting(orgId, "INCOME_PAYMENT", incomePaymentId, who, now);
  return result;
}
