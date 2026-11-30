/**
 * Ziele INCOMING_PAYMENT (Zahlung zu offen gebuchtem Eingangsbeleg) und INCOMING_PAID (Beleg sofort bezahlt buchen, D7).
 * Platzhalter: noch nicht freigegeben, jede Zuordnung und Rücknahme -> `VALIDATION`. Sperren melden bereits den Beleg
 * (Sperrreihenfolge D12), damit die Umsetzung den Rahmen unverändert nutzt.
 */
import type { BankAssignmentLineInput } from "@/schemas/bank-accounting";
import { AccountingError } from "../../errors";
import type { TargetHandler } from "../assign-targets";

type IncomingPaymentLine = Extract<BankAssignmentLineInput, { target: "INCOMING_PAYMENT" }>;
type IncomingPaidLine = Extract<BankAssignmentLineInput, { target: "INCOMING_PAID" }>;

function notAvailable(): never {
  throw new AccountingError("VALIDATION");
}

export const incomingPaymentTarget: TargetHandler<IncomingPaymentLine> = {
  locks: (line) => ({ incomingInvoices: [line.incomingInvoiceId] }),
  undoLocks: (row) => (row.incomingInvoiceId !== null ? { incomingInvoices: [row.incomingInvoiceId] } : {}),
  assign: async () => notAvailable(),
  sameAsStored: async (_ctx, line, row) => row.target === "INCOMING_PAYMENT" && row.incomingInvoiceId === line.incomingInvoiceId,
  undo: async () => notAvailable(),
};

export const incomingPaidTarget: TargetHandler<IncomingPaidLine> = {
  locks: (line) => ({ incomingInvoices: [line.incomingInvoiceId] }),
  undoLocks: (row) => (row.incomingInvoiceId !== null ? { incomingInvoices: [row.incomingInvoiceId] } : {}),
  assign: async () => notAvailable(),
  sameAsStored: async (_ctx, line, row) => row.target === "INCOMING_PAID" && row.incomingInvoiceId === line.incomingInvoiceId,
  undo: async () => notAvailable(),
};
