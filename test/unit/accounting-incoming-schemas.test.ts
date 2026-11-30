import { describe, expect, it } from "vitest";
import { allocationSaveSchema, incomingBookSchema, incomingPaymentSchema, reverseReasonSchema } from "@/schemas/accounting-incoming";
import { manualEntrySchema, periodCloseSchema, periodReopenSchema, taskDismissSchema, taskResolveSchema } from "@/schemas/accounting";
import { ACCOUNTING_ERROR_CODES, ACCOUNTING_ERROR_MESSAGES, AccountingError } from "@/domain/accounting/errors";
import { BLOCKED_BUDGET, POSTING_REASON, RETRY_BACKOFF_MINUTES, TAX_TOLERANCE_CENTS, TIMELINESS_DAYS } from "@/domain/accounting/constants";

const line = { categoryKey: "BUEROBEDARF", netCents: 1000, taxCode: "VST19" };

describe("Kontierung / Buchen / Zahlung", () => {
  it("gueltige Zeile; 51 Zeilen und 0 Zeilen abgelehnt", () => {
    expect(allocationSaveSchema.safeParse({ lines: [line] }).success).toBe(true);
    expect(allocationSaveSchema.safeParse({ lines: Array.from({ length: 51 }, () => line) }).success).toBe(false);
    expect(allocationSaveSchema.safeParse({ lines: Array.from({ length: 50 }, () => line) }).success).toBe(true);
    expect(allocationSaveSchema.safeParse({ lines: [] }).success).toBe(false);
  });

  it("Ausgangs-Steuerschluessel und Betraege ueber int4 abgelehnt", () => {
    expect(allocationSaveSchema.safeParse({ lines: [{ ...line, taxCode: "UST19" }] }).success).toBe(false);
    expect(allocationSaveSchema.safeParse({ lines: [{ ...line, netCents: 2_147_483_648 }] }).success).toBe(false);
    expect(allocationSaveSchema.safeParse({ lines: [{ ...line, netCents: 2_147_483_647 }] }).success).toBe(true);
    expect(allocationSaveSchema.safeParse({ lines: [{ ...line, netCents: -1 }] }).success).toBe(false);
    expect(allocationSaveSchema.safeParse({ lines: [{ ...line, text: "x".repeat(201) }] }).success).toBe(false);
  });

  it("Buchen: PAID braucht Geldkonto", () => {
    expect(incomingBookSchema.safeParse({ mode: "OPEN" }).success).toBe(true);
    expect(incomingBookSchema.safeParse({ mode: "PAID" }).success).toBe(false);
    expect(incomingBookSchema.safeParse({ mode: "PAID", moneyAccountNumber: 1200, bookingDate: "2026-03-05" }).success).toBe(true);
    expect(incomingBookSchema.safeParse({ mode: "OPEN", bookingDate: "2026-02-30" }).success).toBe(false);
  });

  it("Zahlung: Summe > 0, Skonto-Standard 0", () => {
    const base = { paidAt: "2026-03-05", moneyAccountNumber: 1200 };
    expect(incomingPaymentSchema.parse({ ...base, amountCents: 100 }).skontoCents).toBe(0);
    expect(incomingPaymentSchema.safeParse({ ...base, amountCents: 0 }).success).toBe(false);
    expect(incomingPaymentSchema.safeParse({ ...base, amountCents: 0, skontoCents: 5 }).success).toBe(true);
    expect(incomingPaymentSchema.safeParse({ ...base, amountCents: 1, skontoCents: -1 }).success).toBe(false);
    expect(incomingPaymentSchema.safeParse({ ...base, amountCents: 1, note: "x".repeat(201) }).success).toBe(false);
    expect(incomingPaymentSchema.parse({ ...base, amountCents: 1, idempotencyKey: "7F1C2B5E-3D4A-4B6C-8D9E-0A1B2C3D4E5F" }).idempotencyKey).toBe("7f1c2b5e-3d4a-4b6c-8d9e-0a1b2c3d4e5f");
    expect(incomingPaymentSchema.safeParse({ ...base, amountCents: 1, idempotencyKey: "abcdefgh-1" }).success).toBe(false);
  });

  it("Begruendung 10 bis 500 Zeichen", () => {
    expect(reverseReasonSchema.safeParse({ reason: "zu kurz" }).success).toBe(false);
    expect(reverseReasonSchema.safeParse({ reason: "lang genug hier" }).success).toBe(true);
    expect(reverseReasonSchema.safeParse({ reason: "x".repeat(501) }).success).toBe(false);
  });
});

describe("Handbuchung, Perioden, Aufgaben", () => {
  const common = { date: "2026-03-05", text: "Test", reason: "Grund fuer die Buchung", idempotencyKey: "abcdefgh-1" };

  it("CATEGORY und ACCOUNTS gueltig; ACCOUNTS ohne Text, Grund < 10, falscher Schluessel abgelehnt", () => {
    expect(manualEntrySchema.safeParse({ mode: "CATEGORY", categoryKey: "K", flow: "OUT", grossCents: 119, moneyAccountNumber: 1200, ...common }).success).toBe(true);
    expect(manualEntrySchema.safeParse({ mode: "ACCOUNTS", debitAccount: 4900, creditAccount: 1200, amountCents: 100, ...common }).success).toBe(true);
    const noText: Partial<typeof common> = { ...common };
    delete noText.text;
    expect(manualEntrySchema.safeParse({ mode: "ACCOUNTS", debitAccount: 4900, creditAccount: 1200, amountCents: 100, ...noText }).success).toBe(false);
    expect(manualEntrySchema.safeParse({ mode: "ACCOUNTS", debitAccount: 4900, creditAccount: 1200, amountCents: 100, ...common, reason: "kurz" }).success).toBe(false);
    expect(manualEntrySchema.safeParse({ mode: "ACCOUNTS", debitAccount: 4900, creditAccount: 1200, amountCents: 100, ...common, idempotencyKey: "kurz" }).success).toBe(false);
    expect(manualEntrySchema.safeParse({ mode: "ACCOUNTS", debitAccount: 4900, creditAccount: 1200, amountCents: 2_147_483_648, ...common }).success).toBe(false);
    expect(manualEntrySchema.safeParse({ mode: "CATEGORY", categoryKey: "K", flow: "OUT", grossCents: 1, moneyAccountNumber: 1200, taxCode: "VST19", ...common }).success).toBe(true);
    expect(manualEntrySchema.safeParse({ mode: "CATEGORY", categoryKey: "K", flow: "OUT", grossCents: 1, moneyAccountNumber: 1200, taxCode: "GIBTS_NICHT", ...common }).success).toBe(false);
    expect(manualEntrySchema.safeParse({ mode: "CATEGORY", categoryKey: "K", flow: "SIDEWAYS", grossCents: 1, moneyAccountNumber: 1200, ...common }).success).toBe(false);
  });

  it("Periode schliessen/oeffnen", () => {
    expect(periodCloseSchema.safeParse({ year: 2026, month: 3 }).success).toBe(true);
    expect(periodCloseSchema.safeParse({ year: 2026, month: 13 }).success).toBe(false);
    expect(periodReopenSchema.safeParse({ year: 2026, month: 3, reason: "Korrektur noetig", supplement: true }).success).toBe(true);
    expect(periodReopenSchema.safeParse({ year: 2026, month: 3, reason: "kurz", supplement: true }).success).toBe(false);
  });

  it("Aufgabe aufloesen: 2..50 Zeilen, Begruendung", () => {
    const l = { accountNumber: 4900, side: "D", amountCents: 100 };
    const c = { accountNumber: 1200, side: "C", amountCents: 100 };
    expect(taskResolveSchema.safeParse({ reason: "Handauflösung wegen Konto", lines: [l, c] }).success).toBe(true);
    expect(taskResolveSchema.safeParse({ reason: "Handauflösung wegen Konto", lines: [l] }).success).toBe(false);
    expect(taskResolveSchema.safeParse({ reason: "Handauflösung wegen Konto", lines: Array.from({ length: 51 }, () => l) }).success).toBe(false);
    expect(taskResolveSchema.safeParse({ reason: "kurz", lines: [l, c] }).success).toBe(false);
    expect(taskResolveSchema.safeParse({ reason: "Handauflösung wegen Konto", lines: [{ ...l, taxCode: "XYZ" }, c] }).success).toBe(false);
    expect(taskDismissSchema.safeParse({ reason: "nicht relevant hier" }).success).toBe(true);
    expect(taskDismissSchema.safeParse({ reason: "x" }).success).toBe(false);
  });
});

describe("Fehler und Konstanten", () => {
  it("neue Fehlercodes mit festem Text", () => {
    for (const c of ["PERIOD_CLOSED", "PERIOD_NOT_CLOSED", "PERIOD_OPEN_TASKS", "PERIOD_ORDER", "PERIOD_NOT_ENDED", "SUPPLEMENT_REQUIRED", "NO_OPEN_PERIOD", "INCOMING_NOT_BOOKABLE", "INCOMING_BOOKED", "INCOMING_NOT_BOOKED", "HEADER_MISSING", "CURRENCY_UNSUPPORTED", "ALLOCATION_SUM_MISMATCH", "TAX_MISMATCH", "CATEGORY_UNUSABLE", "OVERPAYMENT", "SKONTO_NOT_ALLOWED", "PAYMENTS_EXIST", "PAYMENT_DATE_INVALID", "SKONTO_BEFORE_BOOKING", "IDEMPOTENCY_CONFLICT", "ORIGIN_NOT_REVERSIBLE", "TASK_STATE"] as const) {
      expect(ACCOUNTING_ERROR_CODES).toContain(c);
      expect(ACCOUNTING_ERROR_MESSAGES[c].length).toBeGreaterThan(5);
      expect(new AccountingError(c).message).toBe(ACCOUNTING_ERROR_MESSAGES[c]);
    }
  });

  it("Konstanten laut Brief", () => {
    expect(POSTING_REASON.BLOCKED).toContain("PERIOD_CLOSED");
    expect(POSTING_REASON.SKIPPED).toContain("DISMISSED");
    expect(BLOCKED_BUDGET).toEqual({ INVOICE: 50, PAYMENT: 50 });
    expect([...RETRY_BACKOFF_MINUTES]).toEqual([15, 60, 240, 1440]);
    expect(TIMELINESS_DAYS).toBe(10);
    expect(TAX_TOLERANCE_CENTS).toBe(2);
  });
});
