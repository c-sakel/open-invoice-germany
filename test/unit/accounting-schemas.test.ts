import { describe, expect, it } from "vitest";
import {
  accountingSetupSchema,
  fiscalYearCompleteSchema,
  fiscalYearCreateSchema,
  journalListQuerySchema,
  postingRunSchema,
} from "@/schemas/accounting";
import { AccountingError, ACCOUNTING_ERROR_CODES } from "@/domain/accounting/errors";
import { MAX_JOURNAL_CENTS, POSTING_BATCH } from "@/domain/accounting/constants";

const valid = {
  chart: "SKR03",
  bookkeepingStart: "2026-09-18",
  years: [{ year: 2026, taxation: "SOLL", completeness: "PARTIAL" }],
  vatPeriod: "QUARTER",
  permanentExtension: false,
  creditorMode: "COLLECTIVE",
};

describe("Buchhaltungs-Schemas", () => {
  it("gueltige Einrichtung mit Standardlisten", () => {
    const r = accountingSetupSchema.parse(valid);
    expect(r.missingAccounts).toEqual([]);
    expect(r.openingBalances).toEqual([]);
  });

  it("Einrichtung ohne Jahre wird abgelehnt", () => {
    expect(accountingSetupSchema.safeParse({ ...valid, years: [] }).success).toBe(false);
  });

  it("negativer Betrag und Betrag ueber der Grenze werden abgelehnt", () => {
    const bal = (cents: number) => ({ ...valid, openingBalances: [{ accountNumber: 1200, cents, side: "D" }] });
    expect(accountingSetupSchema.safeParse(bal(-1)).success).toBe(false);
    expect(accountingSetupSchema.safeParse(bal(MAX_JOURNAL_CENTS + 1)).success).toBe(false);
    expect(accountingSetupSchema.safeParse(bal(1.5)).success).toBe(false);
    expect(accountingSetupSchema.safeParse(bal(MAX_JOURNAL_CENTS)).success).toBe(true);
    expect(MAX_JOURNAL_CENTS).toBe(2_147_483_647); // int4 der Spalten (Postgres)
  });

  it("ungueltiger Starttag, Konto ohne Schluessel/Nummer, zu viele Eintraege", () => {
    expect(accountingSetupSchema.safeParse({ ...valid, bookkeepingStart: "2026-02-30" }).success).toBe(false);
    expect(accountingSetupSchema.safeParse({ ...valid, missingAccounts: [{ name: "X" }] }).success).toBe(false);
    expect(accountingSetupSchema.safeParse({ ...valid, missingAccounts: [{ number: 4900, systemKey: "A", name: "X" }] }).success).toBe(false);
    expect(accountingSetupSchema.safeParse({ ...valid, missingAccounts: [{ number: 4900, name: "X" }] }).success).toBe(true);
    const many = Array.from({ length: 51 }, (_, i) => ({ number: 4000 + i, name: "K" }));
    expect(accountingSetupSchema.safeParse({ ...valid, missingAccounts: many }).success).toBe(false);
    const eleven = Array.from({ length: 11 }, (_, i) => ({ year: 2020 + i, taxation: "SOLL", completeness: "COMPLETE" }));
    expect(accountingSetupSchema.safeParse({ ...valid, years: eleven }).success).toBe(false);
  });

  it("Vollstaendigkeitsgrund unter 10 Zeichen wird abgelehnt", () => {
    expect(fiscalYearCompleteSchema.safeParse({ reason: "zu kurz" }).success).toBe(false);
    expect(fiscalYearCompleteSchema.safeParse({ reason: "Alle Ausgaben erfasst" }).success).toBe(true);
    expect(fiscalYearCompleteSchema.safeParse({ reason: "x".repeat(501) }).success).toBe(false);
  });

  it("Geschaeftsjahr, Journal-Abfrage, Buchungslauf", () => {
    expect(fiscalYearCreateSchema.safeParse({ year: 2027, taxation: "IST", completeness: "COMPLETE" }).success).toBe(true);
    expect(fiscalYearCreateSchema.safeParse({ year: 2027, taxation: "X", completeness: "COMPLETE" }).success).toBe(false);
    expect(journalListQuerySchema.parse({}).limit).toBe(50);
    expect(journalListQuerySchema.safeParse({ month: 13 }).success).toBe(false);
    expect(journalListQuerySchema.safeParse({ limit: 201 }).success).toBe(false);
    expect(journalListQuerySchema.safeParse({ origin: "NEIN" }).success).toBe(false);
    expect(postingRunSchema.parse({}).limit).toBe(POSTING_BATCH);
    expect(postingRunSchema.safeParse({ limit: 1001 }).success).toBe(false);
  });

  it("AccountingError traegt Code und festen Text", () => {
    for (const code of ACCOUNTING_ERROR_CODES) {
      const e = new AccountingError(code);
      expect(e.code).toBe(code);
      expect(e.message.length).toBeGreaterThan(5);
    }
  });
});
