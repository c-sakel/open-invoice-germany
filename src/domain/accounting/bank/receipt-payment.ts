/**
 * Bankzahlung zum Beleg (Belegseite): passende offene Umsaetze suchen und Beleg und Zahlung in EINEM Schritt buchen.
 *
 * `paymentsForReceipt` (nur lesend): offene bzw. teilweise zugeordnete Umsaetze der Firma, deren freier Betrag dem offenen
 * Betrag des Belegs entspricht (bei offen gebuchten Belegen auch abzueglich Skonto), Buchungstag ab Belegdatum. Die Wertung
 * ist dieselbe wie im Bankabgleich (`suggestDebitMatches`). `strong`: Betrag genau, dazu Belegnummer, Konto oder Name und
 * zeitnah. Nur der einzige `strong`-Treffer darf vorausgewaehlt werden.
 *
 * `bookReceiptWithPayment`: Der Treffer wird neu berechnet und muss dem angezeigten entsprechen, sonst `BANK_CONFLICT`.
 * Kontierung speichern, Beleg buchen und Umsatz zuordnen laufen in der EINEN Transaktion von `assignBankTransaction`
 * (Ziel INCOMING_PAID, bei offen gebuchten Belegen INCOMING_PAYMENT): Scheitert ein Teil, bleibt nichts davon stehen.
 */
import { dbInternal } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import type { IncomingReason } from "@/domain/bank/match-incoming";
import type { PaymentCreatedBy } from "@/domain/invoice/payment";
import { receiptPaymentSchema } from "@/schemas/bank-accounting";
import type { AllocationSaveInput } from "@/schemas/accounting-incoming";
import { FX_SUGGEST_MAX_BP } from "../constants";
import { AccountingError } from "../errors";
import { ALLOCATION_CHANGED_HINT } from "../incoming/book";
import { allocationSha256, assertIncomingId, cleanActor, parseOrValidation, resolveNow, saveIncomingAllocationWithinTx } from "../incoming/allocation";
import { ALLOCATION_SELECT, isAccountingEnabled } from "../incoming/read";
import { assignBankTransaction, assignmentIdFor, type BankAssignResult } from "./assign";
import { BACKING, isStrongReceipt } from "./proposal-rank";
import { openIncoming, suggestDebitMatches, type DebitSuggestion } from "./suggest-debit";

export interface ReceiptPaymentMatch {
  transactionId: string;
  /** Buchungstag des Umsatzes (JJJJ-MM-TT). */
  day: string;
  /** Betrag, der dem Umsatz zugeordnet wird. */
  amountCents: number;
  skontoCents: number;
  /** Beleg in Fremdwaehrung: Unterschied, der als Kursdifferenz gebucht wird (> 0 weniger gezahlt als offen). */
  fxDifferenceCents?: number;
  counterpartyName: string | null;
  remittance: string;
  /** Bereits zugeordneter Betrag des Umsatzes (Stand der Anzeige). */
  allocatedCents: number;
  reasons: IncomingReason[];
  strong: boolean;
}

const MAX_CANDIDATES = 500;
const MAX_MATCHES = 5;
const DAY_MS = 86_400_000;
/** So lange nach dem Belegdatum wird gesucht. */
const SEARCH_DAYS = 366;
/** Groesster Abschlag (Skonto), der als Zahlung in Frage kommt. */
const MAX_DISCOUNT_PERCENT = 10;

/** Passt der Betrag (genau oder mit Skonto) und ist der Treffer mehr als ein Zufall in weiter Ferne? */
function plausible(s: DebitSuggestion): boolean {
  if (!s.reasons.includes("AMOUNT") && !s.reasons.includes("SKONTO") && !s.reasons.includes("FX")) return false;
  return !s.reasons.includes("DATE_FAR") || s.reasons.some((r) => BACKING.has(r));
}

/**
 * `chosenTxId`: Umsatz, den der Mensch selbst zu diesem Beleg gebracht hat; dann reicht bei Fremdwaehrung ein aehnlicher
 * Betrag. `assumeManualJson`: Angaben von Hand, die noch nicht gespeichert sind (Vorschau im Formular).
 */
export async function paymentsForReceipt(orgId: string, incomingInvoiceId: string, chosenTxId?: string, assumeManualJson?: string): Promise<ReceiptPaymentMatch[]> {
  assertIncomingId(incomingInvoiceId);
  if (!(await isAccountingEnabled(dbInternal, orgId))) return [];
  const doc = await openIncoming(orgId, incomingInvoiceId, assumeManualJson);
  if (doc === null || doc.currency !== "EUR") return [];
  const from = doc.issueDay === null ? null : new Date(`${doc.issueDay}T00:00:00.000Z`);
  const least = doc.target === "INCOMING_PAID" && !doc.foreign ? doc.openCents : Math.floor((doc.openCents * (100 - MAX_DISCOUNT_PERCENT)) / 100);
  const most = doc.foreign ? Math.ceil((doc.openCents * (10_000 + FX_SUGGEST_MAX_BP)) / 10_000) : doc.openCents;
  const txs = await dbInternal.bankTransaction.findMany({
    where: {
      orgId,
      kind: "REGULAR",
      currency: "EUR",
      direction: doc.docType === "CREDIT_NOTE" ? "CRDT" : "DBIT",
      ...(from === null ? {} : { bookingDate: { gte: from, lte: new Date(from.getTime() + SEARCH_DAYS * DAY_MS) } }),
      OR: [
        { status: "OPEN", amountCents: { gte: least, lte: most } },
        { status: "PARTIAL", amountCents: { gte: least } },
      ],
    },
    orderBy: [{ bookingDate: "asc" }, { id: "asc" }],
    take: MAX_CANDIDATES,
    select: { id: true, bookingDate: true, amountCents: true, allocatedCents: true, counterpartyName: true, remittance: true },
  });
  const suggestions = await suggestDebitMatches(orgId, txs.map((t) => t.id), {
    incomingInvoiceId,
    ...(chosenTxId === undefined ? {} : { chosenTxId }),
    ...(assumeManualJson === undefined ? {} : { assumeManualJson }),
  });
  return txs
    .flatMap((t) => {
      const s = (suggestions.get(t.id) ?? []).find(plausible);
      if (s === undefined || t.amountCents - t.allocatedCents !== s.paymentCents) return [];
      const match: ReceiptPaymentMatch = {
        transactionId: t.id,
        day: t.bookingDate.toISOString().slice(0, 10),
        amountCents: s.paymentCents,
        skontoCents: s.skontoCents,
        ...(s.fxDifferenceCents !== undefined ? { fxDifferenceCents: s.fxDifferenceCents } : {}),
        counterpartyName: t.counterpartyName,
        remittance: t.remittance,
        allocatedCents: t.allocatedCents,
        reasons: s.reasons,
        strong: isStrongReceipt(s.reasons),
      };
      return [{ match, score: s.score }];
    })
    .sort((a, b) => b.score - a.score || (a.match.day < b.match.day ? -1 : a.match.day > b.match.day ? 1 : 0))
    .slice(0, MAX_MATCHES)
    .map((x) => x.match);
}

export interface ReceiptAssignOptions {
  createdBy: PaymentCreatedBy;
  now?: Date;
}

/**
 * Beleg und Umsatz verknuepfen. `allocation` speichert die Kontierung in derselben Transaktion; `expectedAllocationSha256`
 * verlangt die gespeicherte (sonst `VALIDATION` mit festem Hinweis).
 */
export function assignReceipt(
  orgId: string,
  transactionId: string,
  p: {
    incomingInvoiceId: string;
    target: DebitSuggestion["target"];
    amountCents: number;
    skontoCents: number;
    /** Beleg in Fremdwaehrung: Unterschied zum offenen Betrag als Kursdifferenz buchen. */
    fxSettled?: boolean;
    expectedAllocatedCents: number;
    idempotencyKey: string;
    allocation?: AllocationSaveInput;
    expectedAllocationSha256?: string;
  },
  actor: string,
  options: ReceiptAssignOptions,
): Promise<BankAssignResult> {
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const base = { incomingInvoiceId: p.incomingInvoiceId, amountCents: p.amountCents, ...(p.fxSettled ? { fxSettled: true } : {}) };
  const prepareWithinTx = async (tx: Prisma.TransactionClient): Promise<void> => {
    if (p.target !== "INCOMING_PAID") return;
    if (p.allocation !== undefined) await saveIncomingAllocationWithinTx(tx, orgId, p.incomingInvoiceId, p.allocation, who, now);
    else if (p.expectedAllocationSha256 !== undefined) {
      const lines = await tx.incomingAllocation.findMany({ where: { orgId, incomingInvoiceId: p.incomingInvoiceId }, orderBy: { lineNo: "asc" }, select: ALLOCATION_SELECT });
      if (allocationSha256(lines) !== p.expectedAllocationSha256) throw new AccountingError("VALIDATION", [ALLOCATION_CHANGED_HINT]);
    }
  };
  return assignBankTransaction(
    orgId,
    transactionId,
    {
      expectedAllocatedCents: p.expectedAllocatedCents,
      idempotencyKey: p.idempotencyKey,
      assignments: [p.target === "INCOMING_PAID" ? { target: "INCOMING_PAID", ...base } : { target: "INCOMING_PAYMENT", ...base, skontoCents: p.skontoCents }],
    },
    who,
    { createdBy: options.createdBy, now, prepareWithinTx },
  );
}

export interface ReceiptPaymentResult {
  /** Nummer der Buchung (Beleg sofort bezahlt bzw. Zahlung). */
  seq: number;
  fiscalYear: number;
  replayed: boolean;
}

export async function bookReceiptWithPayment(orgId: string, incomingInvoiceId: string, raw: unknown, actor: string, options: ReceiptAssignOptions): Promise<ReceiptPaymentResult> {
  const input = parseOrValidation(() => receiptPaymentSchema.parse(raw));
  assertIncomingId(incomingInvoiceId);
  // Wiederholung derselben Anfrage: Der Umsatz ist dann schon zugeordnet; das Ergebnis prueft und meldet die Zuordnung.
  const stored = await dbInternal.bankAssignment.findFirst({
    where: { orgId, id: assignmentIdFor(orgId, input.idempotencyKey, 0) },
    select: { target: true },
  });
  let target: DebitSuggestion["target"];
  if (stored !== null) target = stored.target === "INCOMING_PAID" ? "INCOMING_PAID" : "INCOMING_PAYMENT";
  else {
    const doc = await openIncoming(orgId, incomingInvoiceId);
    const match = (await paymentsForReceipt(orgId, incomingInvoiceId, input.transactionId)).find((m) => m.transactionId === input.transactionId);
    if (doc === null || match === undefined || match.amountCents !== input.amountCents || match.skontoCents !== input.skontoCents || (match.fxDifferenceCents !== undefined) !== (input.fxSettled === true)) throw new AccountingError("BANK_CONFLICT");
    target = doc.target;
  }
  const r = await assignReceipt(orgId, input.transactionId, { ...input, incomingInvoiceId, target }, actor, options);
  const entry = await dbInternal.journalEntry.findFirstOrThrow({ where: { orgId, id: r.assignments[0]!.journalEntryId ?? "" }, select: { seq: true, fiscalYear: true } });
  return { ...entry, replayed: r.replayed };
}
