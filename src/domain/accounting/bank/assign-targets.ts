/**
 * Verteiler der Bankzuordnung: je Ziel (`target`) ein Handler, der die Geldbuchung genau einmal schreibt (A5) und sie bei
 * der Rücknahme per Storno aufhebt. Der Rahmen (`assign.ts`) übernimmt Sperren, Prüfungen des Umsatzes, Idempotenz,
 * `BankAssignment`-Zeilen, Restbetrag/Status, Invariante und Protokolle; Handler schreiben nur ihre Ziel-Datensätze.
 *
 * Sperrreihenfolge (D12): Org -> Bankumsatz -> Gegenumsätze (sortiert) -> Eingangsbelege (sortiert) -> Kassenbücher (sortiert)
 * -> Einnahmen ohne eigene Rechnung (sortiert).
 * Handler melden ihre zusätzlichen Zeilen über `locks`/`undoLocks`, gesperrt wird zentral vor dem ersten Handler.
 */
import type { Prisma } from "@/generated/prisma/client";
import type { PaymentCreatedBy } from "@/domain/invoice/payment";
import type { BankAssignmentLineInput } from "@/schemas/bank-accounting";
import type { Taxation } from "../posting/journal-common";
import type { BankDirection } from "../posting/bank";
import { categoryTarget } from "./targets/category";
import { incomingPaidTarget, incomingPaymentTarget } from "./targets/incoming";
import { cashTarget } from "./targets/cash";
import { incomePaymentTarget } from "./targets/income";
import { recordedTarget } from "./targets/recorded";

export type Tx = Prisma.TransactionClient;
export type AssignTarget = BankAssignmentLineInput["target"];

/** Zusätzliche Zeilensperren eines Ziels (ohne den Umsatz selbst). */
export interface LockSet {
  bankTransactions?: string[];
  incomingInvoices?: string[];
  cashBooks?: string[];
  externalIncomes?: string[];
}

export interface AssignBankTx {
  id: string;
  direction: BankDirection;
  kind: string;
  status: string;
  amountCents: number;
  allocatedCents: number;
  currency: string;
  /** UTC-Mitternacht des Buchungstags (Import-Konvention). */
  bookingDate: Date;
  accountIban: string;
}

interface BaseContext {
  tx: Tx;
  orgId: string;
  actor: string;
  now: Date;
  bankTx: AssignBankTx;
}

export interface AssignContext extends BaseContext {
  createdBy: PaymentCreatedBy;
  /** Buchungstag als ISO-Tag (Berliner Kalendertag des Umsatzes). */
  day: string;
  /** Geldkonto der IBAN des Umsatzes (nie geraten). */
  moneyAccount: number;
  taxation: Taxation;
  /** Buchungstext (fest oder Eingabe), nie der Verwendungszweck. */
  text: string;
  /** Eingabetext der Zuordnung (für Zeile und Wiederholungsvergleich). */
  inputText: string | null;
}

export interface UndoContext extends BaseContext {
  reason: string;
}

/** Gespeicherte Zuordnung (ASSIGN) für Rücknahme und Wiederholungsvergleich. */
export interface AssignmentRow {
  id: string;
  transactionId: string;
  kind: string;
  target: string;
  amountCents: number;
  categoryKey: string | null;
  taxCode: string | null;
  incomingInvoiceId: string | null;
  incomingPaymentId: string | null;
  incomeId: string | null;
  incomePaymentId: string | null;
  journalEntryId: string | null;
  counterpartTransactionId: string | null;
  ruleId: string | null;
  recordedKey: string | null;
  text: string | null;
}

export const ASSIGNMENT_ROW_SELECT = {
  id: true,
  transactionId: true,
  kind: true,
  target: true,
  amountCents: true,
  categoryKey: true,
  taxCode: true,
  incomingInvoiceId: true,
  incomingPaymentId: true,
  incomeId: true,
  incomePaymentId: true,
  journalEntryId: true,
  counterpartTransactionId: true,
  ruleId: true,
  recordedKey: true,
  text: true,
} as const satisfies Prisma.BankAssignmentSelect;

/** Ergebnis eines Ziels: Felder der `BankAssignment`-Zeile. */
export interface AssignOutcome {
  /** null nur bei INCOME_PAYMENT: dort bucht die Buchungsaufgabe der Zahlung. */
  journalEntryId: string | null;
  categoryKey?: string | null;
  taxCode?: string | null;
  incomingInvoiceId?: string | null;
  incomingPaymentId?: string | null;
  incomeId?: string | null;
  incomePaymentId?: string | null;
  counterpartTransactionId?: string | null;
  ruleId?: string | null;
}

export interface UndoOutcome {
  /** Storno-Buchung (bzw. Gegenbuchung) der Rücknahme; null = bucht die Buchungsaufgabe (INCOME_PAYMENT). */
  journalEntryId: string | null;
  bookingDate: Date;
  /** Storno-Datum wegen geschlossener Periode verschoben (Spec 3.7). */
  shifted: boolean;
  incomingPaymentId?: string | null;
  incomePaymentId?: string | null;
  /** Feste Kennungen für das ChangeLog (z. B. gelöste Belegverknüpfungen), nie Beleginhalte. */
  changeLog?: Record<string, unknown>;
}

export interface TargetHandler<L extends BankAssignmentLineInput = BankAssignmentLineInput> {
  locks(line: L): LockSet;
  undoLocks(row: AssignmentRow): LockSet;
  /** Schreibt die Geldbuchung (und Ziel-Datensätze, die vor der Zuordnungszeile entstehen müssen). */
  assign(ctx: AssignContext, line: L, assignmentId: string): Promise<AssignOutcome>;
  /** Ziel-Datensätze, die auf die Zuordnungszeile verweisen (z. B. Kassenbucheintrag). */
  afterAssign?(ctx: AssignContext, line: L, assignmentId: string, outcome: AssignOutcome): Promise<void>;
  /** Wiederholung mit gleicher Idempotenz-Id: entspricht die Zeile der gespeicherten Zuordnung? */
  sameAsStored(ctx: BaseContext, line: L, row: AssignmentRow): Promise<boolean>;
  undo(ctx: UndoContext, row: AssignmentRow, undoId: string): Promise<UndoOutcome>;
  /** Ziel-Datensätze, die auf die UNDO-Zeile verweisen. */
  afterUndo?(ctx: UndoContext, row: AssignmentRow, undoId: string, outcome: UndoOutcome): Promise<void>;
}

type HandlerMap = { [T in AssignTarget]: TargetHandler<Extract<BankAssignmentLineInput, { target: T }>> };

const HANDLERS: HandlerMap = {
  CATEGORY: categoryTarget,
  INCOMING_PAYMENT: incomingPaymentTarget,
  INCOMING_PAID: incomingPaidTarget,
  CASH: cashTarget,
  INCOME_PAYMENT: incomePaymentTarget,
};

/** Handler einer Eingabezeile (typsicher über die Union der Ziele). */
export function handlerForLine<L extends BankAssignmentLineInput>(line: L): TargetHandler<L> {
  return HANDLERS[line.target] as unknown as TargetHandler<L>;
}

/** Nur die Ruecknahme (RECORDED entsteht nie aus einer Eingabe, siehe `@/domain/bank/recorded`). */
export type UndoHandler = Pick<TargetHandler, "undoLocks" | "undo" | "afterUndo">;

/** Ruecknahme einer gespeicherten Zuordnung; unbekanntes Ziel -> null (Zustand unstimmig). */
export function handlerForTarget(target: string): UndoHandler | null {
  if (target === "RECORDED") return recordedTarget;
  const key = (Object.keys(HANDLERS) as AssignTarget[]).find((k) => k === target);
  return key === undefined ? null : (HANDLERS[key] as unknown as TargetHandler);
}

/** Führt Sperrmengen zusammen: dedupliziert und je Art sortiert. */
export function mergeLocks(sets: readonly LockSet[], exclude: string): Required<LockSet> {
  const pick = (f: (s: LockSet) => string[] | undefined): string[] => [...new Set(sets.flatMap((s) => f(s) ?? []))].filter((id) => id !== exclude).sort();
  return { bankTransactions: pick((s) => s.bankTransactions), incomingInvoices: pick((s) => s.incomingInvoices), cashBooks: pick((s) => s.cashBooks), externalIncomes: pick((s) => s.externalIncomes) };
}
