/**
 * Ziel CASH: Bargeldabhebung (DBIT) bzw. -einzahlung (CRDT) über das Kassenbuch.
 * Platzhalter: noch nicht freigegeben, jede Zuordnung und Rücknahme -> `VALIDATION`. Die Sperre meldet bereits das
 * Kassenbuch (Sperrreihenfolge D12); den Kassenbucheintrag legt die Umsetzung in `afterAssign` an (er verweist auf die Zuordnung).
 */
import type { BankAssignmentLineInput } from "@/schemas/bank-accounting";
import { AccountingError } from "../../errors";
import type { TargetHandler } from "../assign-targets";

type CashLine = Extract<BankAssignmentLineInput, { target: "CASH" }>;

function notAvailable(): never {
  throw new AccountingError("VALIDATION");
}

export const cashTarget: TargetHandler<CashLine> = {
  locks: (line) => ({ cashBooks: [line.cashBookId] }),
  undoLocks: () => ({}),
  assign: async () => notAvailable(),
  sameAsStored: async () => false,
  undo: async () => notAvailable(),
};
