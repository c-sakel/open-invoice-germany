/**
 * Ziel INCOME_PAYMENT der Bankzuordnung: Geldeingang bezahlt eine Einnahme ohne eigene Rechnung (`ExternalIncome`).
 *
 * Anders als die uebrigen Ziele schreibt der Handler keine Buchung selbst: die Zahlung laeuft ueber dieselbe Aufgabe wie
 * Rechnungszahlungen (`INCOME_PAYMENT`), damit die Umsatzsteuer bei Ist-Versteuerung genau einmal umgebucht wird. Die
 * Zuordnungszeile hat deshalb `journalEntryId = null`; das Geldkonto ergibt sich aus der IBAN des Umsatzes. So geht der
 * Abgleich auch ohne eingeschaltete Buchhaltung. Zahlungs-Id = Zuordnungs-Id, Zahltag = Buchungstag.
 */
import type { BankAssignmentLineInput } from "@/schemas/bank-accounting";
import { AccountingError, type AccountingErrorCode } from "../../errors";
import { IncomeError, type IncomeErrorCode } from "@/domain/income/errors";
import { recordIncomePaymentWithinTx, reverseIncomePaymentWithinTx } from "@/domain/income/payment";
import type { TargetHandler } from "../assign-targets";

type IncomePaymentLine = Extract<BankAssignmentLineInput, { target: "INCOME_PAYMENT" }>;

const CODES: Partial<Record<IncomeErrorCode, AccountingErrorCode>> = {
  OVERPAYMENT: "OVERPAYMENT",
  SKONTO_NOT_ALLOWED: "SKONTO_NOT_ALLOWED",
  PAYMENT_DATE_INVALID: "PAYMENT_DATE_INVALID",
};

/** Fehler der Einnahmen in der Sprache der Bankzuordnung (feste Codes fuer Oberflaeche und REST). */
async function translated<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof IncomeError) throw new AccountingError(CODES[e.code] ?? "ASSIGNMENT_STATE");
    throw e;
  }
}

export const incomePaymentTarget: TargetHandler<IncomePaymentLine> = {
  locks: (line) => ({ externalIncomes: [line.incomeId] }),
  undoLocks: (row) => (row.incomeId !== null ? { externalIncomes: [row.incomeId] } : {}),

  async assign(ctx, line, assignmentId) {
    if (ctx.bankTx.kind !== "REGULAR" || ctx.bankTx.direction !== "CRDT") throw new AccountingError("BANK_DIRECTION_MISMATCH");
    const data = { amountCents: line.amountCents, skontoCents: line.skontoCents, paidAt: ctx.day, method: "TRANSFER", note: null };
    const res = await translated(() => recordIncomePaymentWithinTx(ctx.tx, ctx.orgId, line.incomeId, data, ctx.actor, ctx.now, assignmentId, "BANK"));
    if (res.replayed) throw new AccountingError("ASSIGNMENT_STATE");
    return { journalEntryId: null, incomeId: line.incomeId, incomePaymentId: res.paymentId };
  },

  async sameAsStored(ctx, line, row) {
    if (row.target !== "INCOME_PAYMENT" || row.incomeId !== line.incomeId || row.incomePaymentId === null) return false;
    const p = await ctx.tx.externalIncomePayment.findFirst({ where: { id: row.incomePaymentId, orgId: ctx.orgId }, select: { amountCents: true, skontoCents: true } });
    return p !== null && p.amountCents === line.amountCents && p.skontoCents === line.skontoCents;
  },

  async undo(ctx, row) {
    if (row.incomePaymentId === null) throw new AccountingError("ASSIGNMENT_STATE");
    const res = await translated(() => reverseIncomePaymentWithinTx(ctx.tx, ctx.orgId, row.incomePaymentId!, ctx.reason, ctx.actor, ctx.now, "BANK"));
    return { journalEntryId: null, bookingDate: res.paidAt, shifted: false, incomePaymentId: res.paymentId, changeLog: { incomeId: res.incomeId, reversedPaymentId: row.incomePaymentId, reversalPaymentId: res.paymentId } };
  },
};
