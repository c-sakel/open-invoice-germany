import { describe, expect, it } from "vitest";
import {
  bankAssignSchema,
  bankRuleAutoBookSchema,
  bankRuleSchema,
  bankUndoAssignmentSchema,
  cashBookSchema,
  cashCountSchema,
  cashEntrySchema,
  cashReverseSchema,
  ledgerIbanSchema,
  ownReceiptSchema,
  receiptLinkSchema,
} from "@/schemas/bank-accounting";
import { ACCOUNTING_ERROR_CODES, ACCOUNTING_ERROR_MESSAGES, AccountingError } from "@/domain/accounting/errors";
import { AUTO_BOOK_HARD_MAX_CENTS, BALANCE_CODES, BANK_TIMELINESS_DAYS, POSTING_REASON, RECEIPT_MISSING_NOTIFY_DAYS, RECEIPT_SUGGEST_DAYS, SKONTO_SUGGEST_MAX_BP } from "@/domain/accounting/constants";

const KEY = "key-12345678";
const line = { target: "CATEGORY", categoryKey: "BUEROBEDARF", amountCents: 1000 } as const;
const assign = (assignments: unknown[], extra: Record<string, unknown> = {}) => ({ expectedAllocatedCents: 0, idempotencyKey: KEY, assignments, ...extra });

describe("bankAssignSchema", () => {
  it("1 bis 20 Zuordnungen, 21 und 0 abgelehnt", () => {
    expect(bankAssignSchema.safeParse(assign([line])).success).toBe(true);
    expect(bankAssignSchema.safeParse(assign(Array.from({ length: 20 }, () => line))).success).toBe(true);
    expect(bankAssignSchema.safeParse(assign(Array.from({ length: 21 }, () => line))).success).toBe(false);
    expect(bankAssignSchema.safeParse(assign([])).success).toBe(false);
  });

  it("Betrag ueber int4 und negativ abgelehnt", () => {
    expect(bankAssignSchema.safeParse(assign([{ ...line, amountCents: 2_147_483_647 }])).success).toBe(true);
    expect(bankAssignSchema.safeParse(assign([{ ...line, amountCents: 2_147_483_648 }])).success).toBe(false);
    expect(bankAssignSchema.safeParse(assign([{ ...line, amountCents: -1 }])).success).toBe(false);
    expect(bankAssignSchema.safeParse(assign([line], { expectedAllocatedCents: 2_147_483_648 })).success).toBe(false);
    expect(bankAssignSchema.safeParse(assign([{ ...line, amountCents: 1.5 }])).success).toBe(false);
  });

  it("Union nach target", () => {
    expect(bankAssignSchema.safeParse(assign([{ target: "INCOMING_PAYMENT", incomingInvoiceId: "i1", amountCents: 100 }])).success).toBe(true);
    expect(bankAssignSchema.parse(assign([{ target: "INCOMING_PAYMENT", incomingInvoiceId: "i1", amountCents: 100 }])).assignments[0]).toMatchObject({ skontoCents: 0 });
    expect(bankAssignSchema.safeParse(assign([{ target: "INCOMING_PAYMENT", incomingInvoiceId: "i1", amountCents: 100, skontoCents: -1 }])).success).toBe(false);
    expect(bankAssignSchema.safeParse(assign([{ target: "INCOMING_PAID", incomingInvoiceId: "i1", amountCents: 100 }])).success).toBe(true);
    expect(bankAssignSchema.safeParse(assign([{ target: "INCOMING_PAID", amountCents: 100 }])).success).toBe(false);
    expect(bankAssignSchema.safeParse(assign([{ target: "CASH", cashBookId: "c1", amountCents: 100 }])).success).toBe(true);
    expect(bankAssignSchema.safeParse(assign([{ target: "CASH", amountCents: 100 }])).success).toBe(false);
    expect(bankAssignSchema.safeParse(assign([{ target: "ANDERES", amountCents: 100 }])).success).toBe(false);
    expect(bankAssignSchema.safeParse(assign([{ ...line, taxCode: "VST19", counterpartTransactionId: "t2", ruleId: "r1" }])).success).toBe(true);
    expect(bankAssignSchema.safeParse(assign([{ ...line, taxCode: "GIBT_ES_NICHT" }])).success).toBe(false);
  });

  it("Idempotenz-Schluessel und Text", () => {
    expect(bankAssignSchema.safeParse(assign([line], { idempotencyKey: "kurz" })).success).toBe(false);
    expect(bankAssignSchema.safeParse(assign([line], { idempotencyKey: "a b c d e f g h" })).success).toBe(false);
    expect(bankAssignSchema.safeParse(assign([line], { idempotencyKey: "x".repeat(101) })).success).toBe(false);
    expect(bankAssignSchema.safeParse(assign([line], { text: "x".repeat(200) })).success).toBe(true);
    expect(bankAssignSchema.safeParse(assign([line], { text: "x".repeat(201) })).success).toBe(false);
  });
});

describe("Rueckgaengig, Regeln, IBAN", () => {
  it("Grund unter 10 Zeichen abgelehnt", () => {
    expect(bankUndoAssignmentSchema.safeParse({ assignmentId: "a1", reason: "zu kurz", idempotencyKey: KEY }).success).toBe(false);
    expect(bankUndoAssignmentSchema.safeParse({ assignmentId: "a1", reason: "x".repeat(501), idempotencyKey: KEY }).success).toBe(false);
    expect(bankUndoAssignmentSchema.safeParse({ assignmentId: "a1", reason: "Falsch zugeordnet", idempotencyKey: KEY }).success).toBe(true);
  });

  it("Regel ohne Bedingung abgelehnt, Spanne min <= max, Text 2..100", () => {
    const base = { name: "Miete", categoryKey: "MIETE" };
    expect(bankRuleSchema.safeParse(base).success).toBe(false);
    expect(bankRuleSchema.safeParse({ ...base, textContains: "Miete" }).success).toBe(true);
    expect(bankRuleSchema.safeParse({ ...base, textContains: "M" }).success).toBe(false);
    expect(bankRuleSchema.safeParse({ ...base, textContains: "x".repeat(101) }).success).toBe(false);
    expect(bankRuleSchema.safeParse({ ...base, amountMinCents: 500, amountMaxCents: 100 }).success).toBe(false);
    expect(bankRuleSchema.safeParse({ ...base, amountMinCents: 100, amountMaxCents: 100 }).success).toBe(true);
    expect(bankRuleSchema.safeParse({ ...base, direction: "DBIT" }).success).toBe(true);
    expect(bankRuleSchema.safeParse({ ...base, counterpartyIban: "de02 1203 0000 0000 2020 51" }).success).toBe(true);
    expect(bankRuleSchema.safeParse({ ...base, counterpartyIban: "DE00120300000000202051" }).success).toBe(false);
    expect(bankRuleSchema.parse({ ...base, textContains: "ab" }).priority).toBe(100);
  });

  it("Autobuchung: Obergrenze 50.000, Bestaetigung Pflicht", () => {
    expect(bankRuleAutoBookSchema.safeParse({ enabled: true, maxCents: 50_000, confirm: true }).success).toBe(true);
    expect(bankRuleAutoBookSchema.safeParse({ enabled: true, maxCents: 50_001, confirm: true }).success).toBe(false);
    expect(bankRuleAutoBookSchema.safeParse({ enabled: true, maxCents: 0, confirm: true }).success).toBe(false);
    expect(bankRuleAutoBookSchema.safeParse({ enabled: true, maxCents: 100, confirm: false }).success).toBe(false);
    expect(bankRuleAutoBookSchema.safeParse({ enabled: true, maxCents: 100 }).success).toBe(false);
    expect(bankRuleAutoBookSchema.safeParse({ enabled: true, confirm: true }).success).toBe(false);
    expect(bankRuleAutoBookSchema.safeParse({ enabled: false, confirm: true }).success).toBe(true);
  });

  it("Konto-IBAN: MOD 97, normalisiert oder null", () => {
    expect(ledgerIbanSchema.parse("de02 1203 0000 0000 2020 51")).toBe("DE02120300000000202051");
    expect(ledgerIbanSchema.parse(null)).toBeNull();
    expect(ledgerIbanSchema.safeParse("DE02120300000000202052").success).toBe(false);
    expect(ledgerIbanSchema.safeParse("").success).toBe(false);
  });
});

describe("Kasse, Belege", () => {
  it("Kassenbuch, Eintrag, Gegenbuchung, Kassensturz", () => {
    expect(cashBookSchema.safeParse({ name: "Hauptkasse" }).success).toBe(true);
    expect(cashBookSchema.safeParse({ name: "" }).success).toBe(false);
    const entry = { cashBookId: "c1", date: "2026-03-05", direction: "OUT", amountCents: 500, categoryKey: "BUEROBEDARF", text: "Papier", idempotencyKey: KEY };
    expect(cashEntrySchema.safeParse(entry).success).toBe(true);
    expect(cashEntrySchema.safeParse({ ...entry, direction: "X" }).success).toBe(false);
    expect(cashEntrySchema.safeParse({ ...entry, text: "" }).success).toBe(false);
    expect(cashEntrySchema.safeParse({ ...entry, date: "2026-02-30" }).success).toBe(false);
    expect(cashEntrySchema.safeParse({ ...entry, amountCents: 2_147_483_648 }).success).toBe(false);
    expect(cashReverseSchema.safeParse({ cashEntryId: "e1", reason: "Irrtum bei der Eingabe", idempotencyKey: KEY }).success).toBe(true);
    expect(cashReverseSchema.safeParse({ cashEntryId: "e1", reason: "kurz", idempotencyKey: KEY }).success).toBe(false);
    expect(cashCountSchema.safeParse({ cashBookId: "c1", date: "2026-03-05", countedCents: 0, idempotencyKey: KEY }).success).toBe(true);
    expect(cashCountSchema.safeParse({ cashBookId: "c1", date: "2026-03-05", countedCents: -1, idempotencyKey: KEY }).success).toBe(false);
  });

  it("Belegverknuepfung: genau eine Quelle; eigener Beleg: Grund 10..500", () => {
    expect(receiptLinkSchema.safeParse({ assignmentId: "a", incomingInvoiceId: "i", idempotencyKey: KEY }).success).toBe(true);
    expect(receiptLinkSchema.safeParse({ cashEntryId: "e", incomingInvoiceId: "i", idempotencyKey: KEY }).success).toBe(true);
    expect(receiptLinkSchema.safeParse({ incomingInvoiceId: "i", idempotencyKey: KEY }).success).toBe(false);
    expect(receiptLinkSchema.safeParse({ assignmentId: "a", cashEntryId: "e", incomingInvoiceId: "i", idempotencyKey: KEY }).success).toBe(false);
    const own = { date: "2026-03-05", amountCents: 1200, payee: "Parkhaus", reason: "Parkticket ohne Quittung", categoryKey: "REISEKOSTEN", idempotencyKey: KEY };
    expect(ownReceiptSchema.safeParse(own).success).toBe(true);
    expect(ownReceiptSchema.safeParse({ ...own, reason: "kurz" }).success).toBe(false);
    expect(ownReceiptSchema.safeParse({ ...own, payee: "x".repeat(101) }).success).toBe(false);
  });
});

describe("Fehler und Konstanten", () => {
  it("neue Fehlercodes mit festen Texten ohne Eingabeinhalt", () => {
    const codes = [
      "BANK_TX_NOT_ASSIGNABLE", "BANK_DIRECTION_MISMATCH", "BANK_OVERALLOCATION", "BANK_CONFLICT", "MONEY_ACCOUNT_MISSING", "IBAN_LOCKED", "IBAN_IN_USE",
      "COUNTERPART_INVALID", "ASSIGNMENT_STATE", "BOOKED_VIA_BANK", "RECEIPT_AMOUNT_MISMATCH", "RULE_INVALID", "AUTOBOOK_NOT_ALLOWED", "CASH_NEGATIVE",
      "CASH_BOOK_ARCHIVED", "CASH_VIA_CASHBOOK", "CASH_DIFF_CATEGORY_REQUIRED", "SUPPLEMENT_NOT_ENABLED",
    ] as const;
    for (const c of codes) {
      expect(ACCOUNTING_ERROR_CODES).toContain(c);
      expect(ACCOUNTING_ERROR_MESSAGES[c].length).toBeGreaterThan(10);
      expect(new AccountingError(c).message).toBe(ACCOUNTING_ERROR_MESSAGES[c]);
    }
    expect(new Set(ACCOUNTING_ERROR_CODES).size).toBe(ACCOUNTING_ERROR_CODES.length);
  });

  it("Konstanten", () => {
    expect(AUTO_BOOK_HARD_MAX_CENTS).toBe(50_000);
    expect(SKONTO_SUGGEST_MAX_BP).toBe(300);
    expect(RECEIPT_SUGGEST_DAYS).toBe(30);
    expect(RECEIPT_MISSING_NOTIFY_DAYS).toBe(7);
    expect(BANK_TIMELINESS_DAYS).toBe(10);
    expect([...BALANCE_CODES]).toEqual(["OPBD", "CLBD", "ITBD", "CLAV", "PRCD", "ITAV"]);
    expect(POSTING_REASON.BLOCKED).toContain("MISSING_BANK_LINK");
  });
});
