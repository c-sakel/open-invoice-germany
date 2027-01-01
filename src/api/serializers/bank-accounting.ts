/**
 * Serialisierer der Bank- und Kassenressourcen der Buchhaltung (`/api/v1/BankTransaction/{id}/...`,
 * `/api/v1/Accounting/{MoneyAccount,BankRule,CashBook,...}`). Geld nur als Integer-Cent, Tage als reines Datum
 * (Berliner Kalendertag), Zeitstempel ISO 8601. IBANs nur maskiert; Verwendungszwecke und Gegenkonto-IBANs kommen nie vor.
 */
import "../openapi-zod-init"; // MUSS vor jedem z.object()-Aufruf hier stehen
import { z } from "zod";
import { iso } from "./common";
import { berlinDateKey } from "@/lib/berlin-time";
import type { BankTransactionAccounting } from "@/domain/accounting/bank/assign-read";
import type { BankAssignResult, BankUndoResult } from "@/domain/accounting/bank/assign";
import type { BalanceCheck } from "@/domain/accounting/bank/balance-check";
import type { MoneyAccountList } from "@/domain/accounting/bank/money-accounts";
import type { MissingReceiptPage, OwnReceiptResult, ReceiptLinkResult } from "@/domain/accounting/bank/receipts";
import type { BankRuleHitView, BankRuleView } from "@/domain/accounting/bank/rules";
import type { CashBookMonthView, CashBookSummary } from "@/domain/accounting/cash/read";
import type { CashEntryResult } from "@/domain/accounting/cash/entry";
import type { CashCountResult } from "@/domain/accounting/cash/count";
import type { CreateCashBookResult } from "@/domain/accounting/cash/book";

const cents = z.number().int();

// ── Zuordnung eines Bankumsatzes ──────────────────────────────────────────────────────────────

export function serializeBankTransactionAccounting(a: BankTransactionAccounting) {
  return {
    objectName: "BankTransactionAccounting" as const,
    enabled: a.enabled,
    transaction: {
      id: a.transaction.id,
      status: a.transaction.status,
      direction: a.transaction.direction,
      kind: a.transaction.kind,
      amountCents: a.transaction.amountCents,
      allocatedCents: a.transaction.allocatedCents,
      currency: a.transaction.currency,
      bookingDate: berlinDateKey(a.transaction.bookingDate),
      accountIbanMasked: a.transaction.accountIbanMasked,
    },
    restCents: a.restCents,
    moneyAccount: a.moneyAccount,
    assignments: a.assignments.map((s) => ({
      id: s.id,
      kind: s.kind,
      target: s.target,
      amountCents: s.amountCents,
      categoryKey: s.categoryKey,
      taxCode: s.taxCode,
      incomingInvoiceId: s.incomingInvoiceId,
      incomeId: s.incomeId,
      recordedKey: s.recordedKey,
      counterpartTransactionId: s.counterpartTransactionId,
      journalEntryId: s.journalEntryId,
      refAssignmentId: s.refAssignmentId,
      undone: s.undone,
      reason: s.reason,
      text: s.text,
      createdBy: s.createdBy,
      createdAt: iso(s.createdAt),
    })),
    matches: a.matches.map((m) => ({
      id: m.id,
      kind: m.kind,
      invoiceId: m.invoiceId,
      invoiceNumber: m.invoiceNumber,
      paymentId: m.paymentId,
      amountCents: m.amountCents,
      confirmedAt: iso(m.confirmedAt),
    })),
    targets: a.targets,
    categories: a.categories.map((c) => ({ key: c.key, name: c.name, direction: c.direction, defaultTaxCode: c.defaultTaxCode, receiptRequired: c.receiptRequired })),
    counterpartSuggestions: a.counterpartSuggestions.map((c) => ({
      id: c.id,
      bookingDate: berlinDateKey(c.bookingDate),
      direction: c.direction,
      kind: c.kind,
      amountCents: c.amountCents,
      status: c.status,
      accountIbanMasked: c.accountIbanMasked,
    })),
  };
}

export const bankTransactionAccountingSchema = z.object({
  objectName: z.literal("BankTransactionAccounting"),
  enabled: z.boolean().describe("Die Buchhaltung ist eingeschaltet; sonst gibt es keine Zuordnung."),
  transaction: z.object({
    id: z.string(),
    status: z.string().describe("OPEN | PARTIAL | MATCHED | IGNORED | RETURN."),
    direction: z.string().describe("CRDT = Gutschrift, DBIT = Belastung."),
    kind: z.string(),
    amountCents: cents,
    allocatedCents: cents,
    currency: z.string(),
    bookingDate: z.string().describe("Buchungstag (Berliner Tag)."),
    accountIbanMasked: z.string().describe("IBAN des Kontos, maskiert."),
  }),
  restCents: cents.describe("Noch nicht zugeordneter Rest."),
  moneyAccount: z.object({ number: cents, name: z.string() }).nullable().describe("Geldkonto der IBAN; null = noch nicht zugeordnet."),
  assignments: z.array(
    z.object({
      id: z.string(),
      kind: z.string().describe("ASSIGN | UNDO."),
      target: z.string().describe("INCOMING_PAYMENT | INCOMING_PAID | CATEGORY | CASH | INCOME_PAYMENT | RECORDED (schon vom Onlineshop oder Zahlungsanbieter eingetragen, vom Programm verbunden)."),
      amountCents: cents,
      categoryKey: z.string().nullable(),
      taxCode: z.string().nullable(),
      incomingInvoiceId: z.string().nullable(),
      incomeId: z.string().nullable().describe("Einnahme ohne eigene Rechnung (nur INCOME_PAYMENT)."),
      recordedKey: z.string().nullable().describe("Schon eingetragene Zahlung (nur RECORDED): order:<Bestellung des Shops> oder payment:<Zahlung>."),
      counterpartTransactionId: z.string().nullable(),
      journalEntryId: z.string().nullable(),
      refAssignmentId: z.string().nullable(),
      undone: z.boolean().describe("Die Zuordnung wurde zurückgenommen."),
      reason: z.string().nullable(),
      text: z.string().nullable(),
      createdBy: z.string(),
      createdAt: z.string().nullable(),
    }),
  ),
  matches: z.array(
    z.object({ id: z.string(), kind: z.string(), invoiceId: z.string(), invoiceNumber: z.string().nullable(), paymentId: z.string().nullable(), amountCents: cents, confirmedAt: z.string().nullable() }),
  ),
  targets: z.array(z.string()).describe("Zulässige Ziele dieses Umsatzes (INVOICE gilt für den Bankabgleich, nur Gutschriften)."),
  categories: z.array(z.object({ key: z.string(), name: z.string(), direction: z.string(), defaultTaxCode: z.string().nullable(), receiptRequired: z.boolean() })),
  counterpartSuggestions: z.array(z.object({ id: z.string(), bookingDate: z.string(), direction: z.string(), kind: z.string(), amountCents: cents, status: z.string(), accountIbanMasked: z.string() })),
});

function serializeTransactionView(t: BankAssignResult["transaction"]) {
  return {
    id: t.id,
    status: t.status,
    direction: t.direction,
    kind: t.kind,
    amountCents: t.amountCents,
    allocatedCents: t.allocatedCents,
    restCents: t.restCents,
    currency: t.currency,
    bookingDate: berlinDateKey(t.bookingDate),
  };
}

const transactionViewSchema = z.object({
  id: z.string(),
  status: z.string(),
  direction: z.string(),
  kind: z.string(),
  amountCents: cents,
  allocatedCents: cents,
  restCents: cents,
  currency: z.string(),
  bookingDate: z.string(),
});

export function serializeAssignResult(r: BankAssignResult) {
  return {
    objectName: "BankAssignment" as const,
    transaction: serializeTransactionView(r.transaction),
    assignments: r.assignments.map((a) => ({
      id: a.id,
      target: a.target,
      amountCents: a.amountCents,
      categoryKey: a.categoryKey,
      taxCode: a.taxCode,
      journalEntryId: a.journalEntryId,
      counterpartTransactionId: a.counterpartTransactionId,
    })),
    replayed: r.replayed,
  };
}

export const assignResultSchema = z.object({
  objectName: z.literal("BankAssignment"),
  transaction: transactionViewSchema,
  assignments: z.array(
    z.object({ id: z.string(), target: z.string(), amountCents: cents, categoryKey: z.string().nullable(), taxCode: z.string().nullable(), journalEntryId: z.string().nullable(), counterpartTransactionId: z.string().nullable() }),
  ),
  replayed: z.boolean().describe("Der Idempotenz-Schlüssel war mit gleichem Inhalt schon verbucht; nichts neu geschrieben."),
});

export function serializeUndoResult(r: BankUndoResult) {
  return {
    objectName: "BankAssignmentUndo" as const,
    transaction: serializeTransactionView(r.transaction),
    undoAssignmentId: r.undoAssignmentId,
    reversedAssignmentId: r.reversedAssignmentId,
    reversalEntryId: r.reversalEntryId,
    bookingDate: r.bookingDate === null ? null : berlinDateKey(r.bookingDate),
    shifted: r.shifted,
    replayed: r.replayed,
  };
}

export const undoResultSchema = z.object({
  objectName: z.literal("BankAssignmentUndo"),
  transaction: transactionViewSchema,
  undoAssignmentId: z.string(),
  reversedAssignmentId: z.string(),
  reversalEntryId: z.string().nullable().describe("Gegenbuchung im Journal; null bei Zuordnungen ohne Buchung."),
  bookingDate: z.string().nullable().describe("Datum der Gegenbuchung (Berliner Tag)."),
  shifted: z.boolean().describe("Das Datum der Gegenbuchung wurde wegen einer geschlossenen Periode verschoben."),
  replayed: z.boolean(),
});

// ── Beleg fehlt, Verknüpfen, Eigenbeleg ────────────────────────────────────────────────────────

export function serializeMissingReceipts(p: MissingReceiptPage) {
  return {
    objectName: "MissingReceiptPage" as const,
    enabled: p.enabled,
    nextCursor: p.nextCursor,
    rows: p.rows.map((r) => ({
      source: r.source,
      id: r.id,
      transactionId: r.transactionId,
      cashBookId: r.cashBookId,
      day: r.day,
      direction: r.direction,
      amountCents: r.amountCents,
      counterparty: r.counterparty,
      categoryKey: r.categoryKey,
      categoryName: r.categoryName,
      ageDays: r.ageDays,
      suggestions: r.suggestions.map((s) => ({
        incomingInvoiceId: s.incomingInvoiceId,
        number: s.number,
        supplierName: s.supplierName,
        issueDate: s.issueDate,
        grossCents: s.grossCents,
        score: s.score,
        reasons: s.reasons,
      })),
    })),
  };
}

export const missingReceiptPageSchema = z.object({
  objectName: z.literal("MissingReceiptPage"),
  enabled: z.boolean(),
  nextCursor: z.string().nullable(),
  rows: z.array(
    z.object({
      source: z.string().describe("BANK | CASH."),
      id: z.string().describe("Id der Zuordnung (BANK) bzw. des Kassenbucheintrags (CASH)."),
      transactionId: z.string().nullable(),
      cashBookId: z.string().nullable(),
      day: z.string().describe("Tag der Buchung (Berliner Tag)."),
      direction: z.string().describe("IN | OUT."),
      amountCents: cents,
      counterparty: z.string().nullable().describe("Bank: Name der Gegenseite, Kasse: Name des Kassenbuchs."),
      categoryKey: z.string(),
      categoryName: z.string(),
      ageDays: cents,
      suggestions: z.array(
        z.object({
          incomingInvoiceId: z.string(),
          number: z.string().nullable(),
          supplierName: z.string().nullable(),
          issueDate: z.string().nullable(),
          grossCents: cents,
          score: z.number(),
          reasons: z.array(z.string()),
        }),
      ),
    }),
  ),
});

export function serializeReceiptLink(r: ReceiptLinkResult) {
  return { objectName: "ReceiptLink" as const, incomingInvoiceId: r.incomingInvoiceId, mode: r.mode, journalEntryId: r.journalEntryId, replayed: r.replayed };
}

export const receiptLinkResultSchema = z.object({
  objectName: z.literal("ReceiptLink"),
  incomingInvoiceId: z.string(),
  mode: z.string().describe("BANK | CASH."),
  journalEntryId: z.string().describe("Geldbuchung, an der der Beleg hängt."),
  replayed: z.boolean(),
});

export function serializeOwnReceipt(r: OwnReceiptResult) {
  return {
    objectName: "OwnReceipt" as const,
    incomingInvoiceId: r.incomingInvoiceId,
    reference: r.reference,
    sha256: r.sha256,
    replayed: r.replayed,
    link: { requested: r.link.requested, linked: r.link.linked, mode: r.link.mode, journalEntryId: r.link.journalEntryId, code: r.link.code },
  };
}

export const ownReceiptResultSchema = z.object({
  objectName: z.literal("OwnReceipt"),
  incomingInvoiceId: z.string(),
  reference: z.string().describe("Kurzkennung auf dem Beleg."),
  sha256: z.string(),
  replayed: z.boolean(),
  link: z
    .object({ requested: z.boolean(), linked: z.boolean(), mode: z.string().nullable(), journalEntryId: z.string().nullable(), code: z.string().nullable().describe("Fachlicher Code, wenn die gewünschte Verknüpfung nicht möglich war.") })
    .describe("Ergebnis der optionalen Verknüpfung; ein Fehlschlag macht den abgelegten Beleg nicht rückgängig."),
});

// ── Geldkonten und Saldo-Abgleich ──────────────────────────────────────────────────────────────

export function serializeMoneyAccounts(l: MoneyAccountList) {
  return {
    objectName: "MoneyAccountList" as const,
    accounts: l.accounts.map((a) => ({ number: a.number, name: a.name, kind: a.kind, systemKey: a.systemKey, archived: a.archived, ibanMasked: a.ibanMasked, isCash: a.isCash, hasLines: a.hasLines })),
    unassigned: l.unassigned.map((u) => ({ ibanMasked: u.ibanMasked, rows: u.rows })),
  };
}

export const moneyAccountListSchema = z.object({
  objectName: z.literal("MoneyAccountList"),
  accounts: z.array(
    z.object({
      number: cents,
      name: z.string(),
      kind: z.string(),
      systemKey: z.string().nullable(),
      archived: z.boolean(),
      ibanMasked: z.string().nullable().describe("Maskierte IBAN; null = ohne Bankkonto."),
      isCash: z.boolean(),
      hasLines: z.boolean().describe("Das Konto hat Buchungszeilen; eine gesetzte IBAN ist dann gesperrt."),
    }),
  ),
  unassigned: z.array(z.object({ ibanMasked: z.string(), rows: cents })).describe("IBANs aus Importen ohne Geldkonto (die Zuordnung gibt es nur in der Oberfläche)."),
});

export function serializeBalanceCheck(b: BalanceCheck) {
  return {
    objectName: "BalanceCheck" as const,
    asOf: b.asOf,
    unassignedIbans: b.unassignedIbans,
    accounts: b.accounts.map((a) => ({
      accountNumber: a.accountNumber,
      accountName: a.accountName,
      ibanMasked: a.ibanMasked,
      status: a.status,
      latest:
        a.latest === null
          ? null
          : { date: a.latest.date, code: a.latest.code, statementCents: a.latest.statementCents, journalCents: a.latest.journalCents, differenceCents: a.latest.differenceCents },
      differenceCents: a.differenceCents,
      firstDeviationDate: a.firstDeviationDate,
      openTransactions: { count: a.openTransactions.count, restCents: a.openTransactions.restCents },
      openTransit: { count: a.openTransit.count, cents: a.openTransit.cents },
    })),
  };
}

export const balanceCheckSchema = z.object({
  objectName: z.literal("BalanceCheck"),
  asOf: z.string().describe("Berliner Tag der Auswertung."),
  unassignedIbans: z.array(z.string()).describe("Maskierte IBANs mit Salden oder Umsätzen, aber ohne Geldkonto."),
  accounts: z.array(
    z.object({
      accountNumber: cents,
      accountName: z.string(),
      ibanMasked: z.string(),
      status: z.string().describe("OK | DEVIATION | NO_STATEMENT."),
      latest: z
        .object({ date: z.string(), code: z.string().describe("CLBD | ITBD | CLAV."), statementCents: cents, journalCents: cents, differenceCents: cents.describe("Journalsaldo minus Auszugssaldo.") })
        .nullable()
        .describe("Jüngster Auszugssaldo; null = noch kein Saldo importiert."),
      differenceCents: cents,
      firstDeviationDate: z.string().nullable().describe("Beginn der bis zum jüngsten Saldo anhaltenden Abweichung."),
      openTransactions: z.object({ count: cents, restCents: cents.describe("Gutschrift +, Belastung -.") }),
      openTransit: z.object({ count: cents, cents: cents.describe("Umbuchungen ohne Gegenumsatz; Gutschrift +, Belastung -.") }),
    }),
  ),
});

// ── Bankregeln ─────────────────────────────────────────────────────────────────────────────────

export function serializeBankRule(r: BankRuleView) {
  return {
    objectName: "BankRule" as const,
    id: r.id,
    name: r.name,
    priority: r.priority,
    enabled: r.enabled,
    archived: r.archived,
    direction: r.direction,
    accountIbanMasked: r.accountIbanMasked,
    hasCounterpartyIban: r.hasCounterpartyIban,
    textContains: r.textContains,
    amountMinCents: r.amountMinCents,
    amountMaxCents: r.amountMaxCents,
    categoryKey: r.categoryKey,
    taxCode: r.taxCode,
    autoBook: r.autoBook,
    autoBookMaxCents: r.autoBookMaxCents,
    autoBookEnabledAt: iso(r.autoBookEnabledAt),
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
}

export const bankRuleSchemaOut = z.object({
  objectName: z.literal("BankRule"),
  id: z.string(),
  name: z.string(),
  priority: z.number().int(),
  enabled: z.boolean(),
  archived: z.boolean(),
  direction: z.string().nullable().describe("CRDT | DBIT oder keine Bedingung."),
  accountIbanMasked: z.string().nullable().describe("Eigene IBAN der Bedingung, maskiert."),
  hasCounterpartyIban: z.boolean().describe("Die Regel hat eine Gegenkonto-Bedingung (nicht zurücklesbar)."),
  textContains: z.string().nullable(),
  amountMinCents: cents.nullable(),
  amountMaxCents: cents.nullable(),
  categoryKey: z.string(),
  taxCode: z.string().nullable(),
  autoBook: z.boolean().describe("Autobuchung eingeschaltet. Den Schalter gibt es nur in der Oberfläche."),
  autoBookMaxCents: cents.nullable(),
  autoBookEnabledAt: z.string().nullable(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

export function serializeBankRuleHit(h: BankRuleHitView) {
  return {
    objectName: "BankRuleHit" as const,
    id: h.id,
    ruleId: h.ruleId,
    transactionId: h.transactionId,
    outcome: h.outcome,
    reasonCode: h.reasonCode,
    assignmentId: h.assignmentId,
    createdAt: iso(h.createdAt),
  };
}

export const bankRuleHitSchema = z.object({
  objectName: z.literal("BankRuleHit"),
  id: z.string(),
  ruleId: z.string(),
  transactionId: z.string(),
  outcome: z.string().describe("SUGGESTED | AUTO_BOOKED | AUTO_SKIPPED."),
  reasonCode: z.string().nullable().describe("Fester Grund, wenn die Autobuchung übersprungen wurde."),
  assignmentId: z.string().nullable(),
  createdAt: z.string().nullable(),
});

// ── Kassenbuch ─────────────────────────────────────────────────────────────────────────────────

export function serializeCashBookSummary(b: CashBookSummary) {
  return { objectName: "CashBook" as const, id: b.id, name: b.name, accountNumber: b.accountNumber, currency: b.currency, archived: b.archived, balanceCents: b.balanceCents };
}

export const cashBookSchemaOut = z.object({
  objectName: z.literal("CashBook"),
  id: z.string(),
  name: z.string(),
  accountNumber: cents,
  currency: z.string(),
  archived: z.boolean(),
  balanceCents: cents.describe("Aktueller Bestand (Journalsaldo des Kassenkontos)."),
});

export function serializeCreatedCashBook(b: CreateCashBookResult) {
  return { objectName: "CashBookCreated" as const, id: b.id, name: b.name, accountNumber: b.accountNumber, replayed: b.replayed };
}

export const cashBookCreatedSchema = z.object({ objectName: z.literal("CashBookCreated"), id: z.string(), name: z.string(), accountNumber: cents, replayed: z.boolean() });

export function serializeCashMonth(m: CashBookMonthView) {
  return {
    objectName: "CashBookMonth" as const,
    cashBook: { id: m.cashBook.id, name: m.cashBook.name, accountNumber: m.cashBook.accountNumber, archived: m.cashBook.archived },
    year: m.year,
    month: m.month,
    openingCents: m.openingCents,
    closingCents: m.closingCents,
    negativeDays: m.negativeDays,
    notice: m.notice,
    rows: m.rows.map((r) => ({
      day: r.day,
      journalEntryId: r.journalEntryId,
      journalNumber: r.journalNumber,
      cashNumber: r.cashNumber,
      kind: r.kind,
      origin: r.origin,
      text: r.text,
      inCents: r.inCents,
      outCents: r.outCents,
      balanceCents: r.balanceCents,
      receipt: r.receipt === null ? null : { id: r.receipt.id, number: r.receipt.number },
      parts: r.parts.map((p) => ({ categoryKey: p.categoryKey, taxCode: p.taxCode, amountCents: p.amountCents })),
      negativeDay: r.negativeDay,
    })),
  };
}

export const cashBookMonthSchema = z.object({
  objectName: z.literal("CashBookMonth"),
  cashBook: z.object({ id: z.string(), name: z.string(), accountNumber: cents, archived: z.boolean() }),
  year: cents,
  month: cents,
  openingCents: cents,
  closingCents: cents,
  negativeDays: z.array(z.string()).describe("Tage mit negativem Tagesendbestand (Hinweis, § 146 AO)."),
  notice: z.string().describe("Fester Hinweis: kein Kassensystem."),
  rows: z.array(
    z.object({
      day: z.string(),
      journalEntryId: z.string(),
      journalNumber: z.string(),
      cashNumber: cents.nullable().describe("Laufende Nummer im Kassenbuch; null bei Bewegungen außerhalb des Kassenbuchs."),
      kind: z.string().nullable().describe("CATEGORY | BANK | COUNT_DIFF | REVERSAL."),
      origin: z.string(),
      text: z.string(),
      inCents: cents,
      outCents: cents,
      balanceCents: cents,
      receipt: z.object({ id: z.string(), number: z.string().nullable() }).nullable(),
      parts: z.array(z.object({ categoryKey: z.string(), taxCode: z.string().nullable(), amountCents: cents })).describe("Kategorien des Eintrags; mehrere bei einer Aufteilung, leer bei Bewegungen außerhalb des Kassenbuchs."),
      negativeDay: z.boolean(),
    }),
  ),
});

export function serializeCashEntry(e: CashEntryResult) {
  return {
    objectName: "CashEntry" as const,
    id: e.id,
    cashBookId: e.cashBookId,
    seq: e.seq,
    date: e.date,
    direction: e.direction,
    amountCents: e.amountCents,
    kind: e.kind,
    categoryKey: e.categoryKey,
    journalEntryId: e.journalEntryId,
    receiptId: e.receiptId,
    replayed: e.replayed,
  };
}

export const cashEntryResultSchema = z.object({
  objectName: z.literal("CashEntry"),
  id: z.string(),
  cashBookId: z.string(),
  seq: cents.describe("Laufende Nummer im Kassenbuch."),
  date: z.string(),
  direction: z.string().describe("IN | OUT."),
  amountCents: cents,
  kind: z.string().describe("CATEGORY | BANK | COUNT_DIFF | REVERSAL."),
  categoryKey: z.string().nullable(),
  journalEntryId: z.string(),
  receiptId: z.string().nullable(),
  replayed: z.boolean(),
});

export function serializeCashCount(c: CashCountResult) {
  return {
    objectName: "CashCount" as const,
    id: c.id,
    cashBookId: c.cashBookId,
    date: c.date,
    countedCents: c.countedCents,
    bookBalanceCents: c.bookBalanceCents,
    differenceCents: c.differenceCents,
    differenceEntryId: c.differenceEntryId,
    differenceSeq: c.differenceSeq,
    replayed: c.replayed,
  };
}

export const cashCountResultSchema = z.object({
  objectName: z.literal("CashCount"),
  id: z.string(),
  cashBookId: z.string(),
  date: z.string(),
  countedCents: cents,
  bookBalanceCents: cents,
  differenceCents: cents.describe("Gezählt minus Buchbestand (ohne Steuer)."),
  differenceEntryId: z.string().nullable().describe("Differenz-Eintrag, nur bei Differenz ungleich 0."),
  differenceSeq: cents.nullable(),
  replayed: z.boolean(),
});
