/**
 * Ziele der Bankzuordnung auf der Eingangsseite (Geld, GoBD):
 *
 * - INCOMING_PAYMENT: Zahlung zu einem offen gebuchten Eingangsbeleg über den Zahlungskern der Eingangsseite
 *   (`recordIncomingPaymentWithinTx`, `via BANK`): Betrag und Skonto der Zeile, Zahltag = Buchungstag des Umsatzes,
 *   Geldkonto der IBAN, Zahlungs-Id = Zuordnungs-Id. Belastung (DBIT) für Rechnung/Quittung/Eigenbeleg, Gutschrift (CRDT)
 *   für die Erstattung einer Lieferanten-Gutschrift. Die Zahlungsbuchung ist die einzige Geldbuchung der Zuordnung (A5).
 * - INCOMING_PAID (D7): ungebuchter Beleg mit gespeicherter Kontierung wird sofort bezahlt gebucht (`bookIncomingInvoiceWithinTx`,
 *   Modus PAID gegen das Geldkonto der IBAN, Buchungstag des Umsatzes); Belegbrutto = Betrag (`RECEIPT_AMOUNT_MISMATCH`).
 *   Die Belegbuchung ist die Geldbuchung der Zuordnung.
 * - Beleg in Fremdwährung mit `fxSettled`: Der Umsatz bezahlt ihn vollständig, der Unterschied ist Kursdifferenz.
 * - Rücknahme: Gegenbuchung der Zahlung (`reverseIncomingPaymentWithinTx`, Beleg wieder offen) bzw. Storno der Belegbuchung
 *   (`reverseIncomingBookingWithinTx`, Beleg wieder ungebucht).
 *
 * Sperren meldet der Handler (Beleg), gesperrt wird zentral in der Reihenfolge D12. Fremde oder unbekannte Belege -> 404.
 */
import type { BankAssignmentLineInput } from "@/schemas/bank-accounting";
import type { IncomingPaymentInput } from "@/schemas/accounting-incoming";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "../../errors";
import { bookIncomingInvoiceWithinTx, reverseIncomingBookingWithinTx } from "../../incoming/book";
import { recordIncomingPaymentWithinTx, reverseIncomingPaymentWithinTx } from "../../incoming/payment";
import type { AssignBankTx, TargetHandler, Tx } from "../assign-targets";

type IncomingPaymentLine = Extract<BankAssignmentLineInput, { target: "INCOMING_PAYMENT" }>;
type IncomingPaidLine = Extract<BankAssignmentLineInput, { target: "INCOMING_PAID" }>;

const NOT_FOUND = "Eingangsrechnung nicht gefunden.";
/** Belastungen bezahlen Rechnungen, Quittungen und Eigenbelege. */
const DEBIT_DOC_TYPES: ReadonlySet<string> = new Set(["INVOICE", "RECEIPT", "OWN_RECEIPT"]);

/** Belegtyp eines Belegs der Firma (unbekannt/fremd -> 404). */
async function loadDocType(tx: Tx, orgId: string, id: string): Promise<string> {
  const row = await tx.incomingInvoice.findFirst({ where: { id, orgId }, select: { docType: true } });
  if (!row) throw new NotFoundError(NOT_FOUND);
  return row.docType;
}

/**
 * Richtung passend zum Belegtyp: DBIT für Rechnung/Quittung/Eigenbeleg, CRDT für Gutschrift; Rückgaben eigener Zahlungen
 * (kind ≠ REGULAR) laufen nur über die Umbuchung, nie auf einen Beleg.
 */
function assertDirection(bankTx: AssignBankTx, docType: string): void {
  const ok = bankTx.kind === "REGULAR" && (bankTx.direction === "DBIT" ? DEBIT_DOC_TYPES.has(docType) : docType === "CREDIT_NOTE");
  if (!ok) throw new AccountingError("BANK_DIRECTION_MISMATCH");
}

export const incomingPaymentTarget: TargetHandler<IncomingPaymentLine> = {
  locks: (line) => ({ incomingInvoices: [line.incomingInvoiceId] }),
  undoLocks: (row) => (row.incomingInvoiceId !== null ? { incomingInvoices: [row.incomingInvoiceId] } : {}),

  async assign(ctx, line, assignmentId) {
    assertDirection(ctx.bankTx, await loadDocType(ctx.tx, ctx.orgId, line.incomingInvoiceId));
    const input: IncomingPaymentInput = { amountCents: line.amountCents, skontoCents: line.skontoCents, paidAt: ctx.day, moneyAccountNumber: ctx.moneyAccount, ...(line.fxSettled ? { fxSettled: true } : {}) };
    const res = await recordIncomingPaymentWithinTx(ctx.tx, ctx.orgId, line.incomingInvoiceId, input, ctx.actor, ctx.now, assignmentId, { via: "BANK" });
    // Eine Zahlung mit der Zuordnungs-Id ohne Zuordnungszeile wäre ein unstimmiger Zustand (die Wiederholung prüft der Rahmen).
    if (res.replayed) throw new AccountingError("ASSIGNMENT_STATE");
    return { journalEntryId: res.entryId, incomingInvoiceId: line.incomingInvoiceId, incomingPaymentId: res.paymentId };
  },

  async sameAsStored(ctx, line, row) {
    if (row.target !== "INCOMING_PAYMENT" || row.incomingInvoiceId !== line.incomingInvoiceId || row.incomingPaymentId === null) return false;
    const p = await ctx.tx.incomingPayment.findFirst({ where: { id: row.incomingPaymentId, orgId: ctx.orgId }, select: { incomingInvoiceId: true, amountCents: true, skontoCents: true, fxDifferenceCents: true } });
    return p !== null && (p.fxDifferenceCents === 0 || line.fxSettled === true) && p.incomingInvoiceId === line.incomingInvoiceId && p.amountCents === line.amountCents && p.skontoCents === line.skontoCents;
  },

  async undo(ctx, row) {
    if (row.incomingPaymentId === null || row.incomingInvoiceId === null) throw new AccountingError("ASSIGNMENT_STATE");
    const res = await reverseIncomingPaymentWithinTx(ctx.tx, ctx.orgId, row.incomingPaymentId, ctx.reason, ctx.actor, ctx.now, { via: "BANK" });
    if (res.incomingInvoiceId !== row.incomingInvoiceId) throw new AccountingError("ASSIGNMENT_STATE");
    return {
      journalEntryId: res.reversalEntryId,
      bookingDate: res.bookingDate,
      shifted: res.shifted,
      incomingPaymentId: res.paymentId,
      changeLog: { incomingInvoiceId: row.incomingInvoiceId, reversedPaymentId: res.reversedPaymentId, reversalPaymentId: res.paymentId },
    };
  },
};

export const incomingPaidTarget: TargetHandler<IncomingPaidLine> = {
  locks: (line) => ({ incomingInvoices: [line.incomingInvoiceId] }),
  undoLocks: (row) => (row.incomingInvoiceId !== null ? { incomingInvoices: [row.incomingInvoiceId] } : {}),

  async assign(ctx, line) {
    assertDirection(ctx.bankTx, await loadDocType(ctx.tx, ctx.orgId, line.incomingInvoiceId));
    const res = await bookIncomingInvoiceWithinTx(
      ctx.tx,
      ctx.orgId,
      line.incomingInvoiceId,
      { mode: "PAID", moneyAccountNumber: ctx.moneyAccount, bookingDate: ctx.day },
      ctx.actor,
      ctx.now,
      { via: "BANK", expectedGrossCents: line.amountCents, fxSettled: line.fxSettled === true },
    );
    return { journalEntryId: res.entryId, incomingInvoiceId: line.incomingInvoiceId };
  },

  sameAsStored: async (_ctx, line, row) => row.target === "INCOMING_PAID" && row.incomingInvoiceId === line.incomingInvoiceId,

  async undo(ctx, row) {
    if (row.incomingInvoiceId === null || row.journalEntryId === null) throw new AccountingError("ASSIGNMENT_STATE");
    const res = await reverseIncomingBookingWithinTx(ctx.tx, ctx.orgId, row.incomingInvoiceId, ctx.reason, ctx.actor, ctx.now, { via: "BANK", expectedEntryId: row.journalEntryId });
    return {
      journalEntryId: res.reversalEntryId,
      bookingDate: res.bookingDate,
      shifted: res.shifted,
      changeLog: { incomingInvoiceId: row.incomingInvoiceId, reversedEntryId: row.journalEntryId },
    };
  },
};
