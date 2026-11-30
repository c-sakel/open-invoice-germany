/** Zod-Schemas der Auswertung: Grenzen, Pflichtfelder, feste Meldungen. */
import { describe, expect, it } from "vitest";
import {
  assetCancelSchema,
  assetDisposeSchema,
  depreciationReverseSchema,
  depreciationRunSchema,
  fiscalYearVatSchema,
  fixedAssetCreateSchema,
  fixedAssetPatchSchema,
  reportYearQuerySchema,
  snapshotMarkSchema,
  tenDayDecisionSchema,
  vatPeriodQuerySchema,
  withdrawalSchema,
  zmPeriodSchema,
} from "@/schemas/accounting-report";
import { CATEGORY_DIRECTIONS } from "@/schemas/accounting";

const KEY = "key-12345678";
const HASH = "a".repeat(64);
const REASON = "Begründung lang genug";
const common = { name: "Notebook", group: "OFFICE", idempotencyKey: KEY };

describe("Berichtsabfragen", () => {
  it("Jahr 2000..2999, Text aus der Abfrage wird gewandelt", () => {
    expect(reportYearQuerySchema.parse({ year: "2026" })).toEqual({ year: 2026 });
    expect(reportYearQuerySchema.parse({ year: 2026, formYear: "2025" })).toEqual({ year: 2026, formYear: 2025 });
    for (const bad of [1999, 3000, "", "abc", 2026.5]) expect(reportYearQuerySchema.safeParse({ year: bad }).success).toBe(false);
    expect(reportYearQuerySchema.safeParse({ year: 2026, formYear: 1999 }).success).toBe(false);
  });
  it("Zeitraum MM oder Q1..Q4", () => {
    for (const ok of ["01", "09", "12", "Q1", "Q4"]) expect(vatPeriodQuerySchema.safeParse({ year: 2026, period: ok }).success).toBe(true);
    for (const bad of ["1", "00", "13", "Q0", "Q5", "q1", ""]) expect(vatPeriodQuerySchema.safeParse({ year: 2026, period: bad }).success).toBe(false);
  });
});

describe("Anlagegut anlegen", () => {
  it("LINE, MANUAL, OPENING gültig", () => {
    expect(fixedAssetCreateSchema.safeParse({ ...common, source: "LINE", acquisitionLineId: "l1", method: "LINEAR", usefulLifeMonths: 36 }).success).toBe(true);
    expect(fixedAssetCreateSchema.safeParse({ ...common, source: "MANUAL", acquisitionDate: "2026-03-05", costCents: 119_000, ledgerAccountId: "a1", method: "LINEAR", usefulLifeMonths: 36 }).success).toBe(true);
    expect(
      fixedAssetCreateSchema.safeParse({ ...common, source: "OPENING", costCents: 120_000, openingBookValueCents: 50_000, openingRemainingMonths: 24, ledgerAccountId: "a1", acquisitionDate: "2023-01-10", method: "LINEAR", usefulLifeMonths: 60 }).success,
    ).toBe(true);
  });
  it("Nutzungsdauer bei GWG und Sammelposten abgelehnt, bei LINEAR Pflicht", () => {
    const base = { ...common, source: "MANUAL", acquisitionDate: "2026-03-05", costCents: 50_000, ledgerAccountId: "a1" };
    expect(fixedAssetCreateSchema.safeParse({ ...base, method: "GWG", usefulLifeMonths: 36 }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, method: "POOL", usefulLifeMonths: 60 }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, method: "GWG" }).success).toBe(true);
    expect(fixedAssetCreateSchema.safeParse({ ...base, method: "LINEAR" }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, method: "LINEAR", usefulLifeMonths: 601 }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, method: "LINEAR", usefulLifeMonths: 0 }).success).toBe(false);
  });
  it("Betrag über int4 oder 0 abgelehnt, Namen und Schlüssel geprüft", () => {
    const base = { ...common, source: "MANUAL", acquisitionDate: "2026-03-05", ledgerAccountId: "a1", method: "GWG" };
    expect(fixedAssetCreateSchema.safeParse({ ...base, costCents: 2_147_483_648 }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, costCents: 0 }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, costCents: 10.5 }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, costCents: 100, name: "" }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, costCents: 100, name: "x".repeat(121) }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, costCents: 100, idempotencyKey: "kurz" }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, costCents: 100, acquisitionDate: "2026-02-30" }).success).toBe(false);
  });
  it("Restmonate 1..600", () => {
    const base = { ...common, source: "OPENING", costCents: 5000, openingBookValueCents: 1000, ledgerAccountId: "a1", acquisitionDate: "2023-01-10", method: "LINEAR", usefulLifeMonths: 60 };
    expect(fixedAssetCreateSchema.safeParse({ ...base, openingRemainingMonths: 0 }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, openingRemainingMonths: 601 }).success).toBe(false);
  });
  it("Altbestand: Anschaffungskosten Pflicht und mindestens Restbuchwert, Übernahmemonat JJJJ-MM", () => {
    const base = { ...common, source: "OPENING", openingBookValueCents: 1000, openingRemainingMonths: 12, ledgerAccountId: "a1", acquisitionDate: "2024-05-10", method: "LINEAR", usefulLifeMonths: 60 };
    expect(fixedAssetCreateSchema.safeParse(base).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, costCents: 999 }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, costCents: 1000 }).success).toBe(true);
    expect(fixedAssetCreateSchema.safeParse({ ...base, costCents: 5000, takeoverMonth: "2026-09" }).success).toBe(true);
    expect(fixedAssetCreateSchema.safeParse({ ...base, costCents: 5000, takeoverMonth: "2026-13" }).success).toBe(false);
    expect(fixedAssetCreateSchema.safeParse({ ...base, costCents: 5000, takeoverMonth: "2026-09-01" }).success).toBe(false);
  });
});

describe("Stammtext, Abgang, Storno", () => {
  it("Patch nur Name, Inventarnummer, Notiz", () => {
    expect(fixedAssetPatchSchema.safeParse({ name: "Neu", idempotencyKey: KEY }).success).toBe(true);
    expect(fixedAssetPatchSchema.safeParse({ note: "x".repeat(501), idempotencyKey: KEY }).success).toBe(false);
    expect(fixedAssetPatchSchema.safeParse({ costCents: 5, idempotencyKey: KEY }).success).toBe(false);
    expect(fixedAssetPatchSchema.safeParse({ method: "GWG", idempotencyKey: KEY }).success).toBe(false);
  });
  it("Grund 10..500 Zeichen", () => {
    expect(assetDisposeSchema.safeParse({ date: "2026-05-01", kind: "SALE", reason: "kurz", idempotencyKey: KEY }).success).toBe(false);
    expect(assetDisposeSchema.safeParse({ date: "2026-05-01", kind: "SCRAP", reason: REASON, idempotencyKey: KEY }).success).toBe(true);
    expect(assetDisposeSchema.safeParse({ date: "2026-05-01", kind: "GIFT", reason: REASON, idempotencyKey: KEY }).success).toBe(false);
    expect(assetCancelSchema.safeParse({ reason: "x".repeat(501), idempotencyKey: KEY }).success).toBe(false);
    expect(depreciationReverseSchema.safeParse({ year: 2026, reason: "kurz", idempotencyKey: KEY }).success).toBe(false);
  });
});

describe("AfA-Lauf, Wertabgabe, 10-Tage-Regel", () => {
  it("previewHash: genau 64 Kleinbuchstaben-Hex", () => {
    expect(depreciationRunSchema.safeParse({ year: 2026, previewHash: HASH, idempotencyKey: KEY }).success).toBe(true);
    for (const bad of ["a".repeat(63), "A".repeat(64), "g".repeat(64), ""]) {
      expect(depreciationRunSchema.safeParse({ year: 2026, previewHash: bad, idempotencyKey: KEY }).success).toBe(false);
    }
  });
  it("Wertabgabe: Netto 1..int4, Grund Pflicht", () => {
    const ok = { categoryKey: "WERTABGABE_WAREN_19", date: "2026-06-30", netCents: 10_000, reason: REASON, idempotencyKey: KEY };
    expect(withdrawalSchema.safeParse(ok).success).toBe(true);
    expect(withdrawalSchema.safeParse({ ...ok, netCents: 0 }).success).toBe(false);
    expect(withdrawalSchema.safeParse({ ...ok, netCents: 2_147_483_648 }).success).toBe(false);
    expect(withdrawalSchema.safeParse({ ...ok, reason: "zu kurz" }).success).toBe(false);
  });
  it("10-Tage-Entscheidung", () => {
    const ok = { journalEntryId: "e1", targetYear: 2026, dueDate: "2026-01-05", decision: "CONFIRMED", idempotencyKey: KEY };
    expect(tenDayDecisionSchema.safeParse(ok).success).toBe(true);
    expect(tenDayDecisionSchema.safeParse({ ...ok, decision: "MAYBE" }).success).toBe(false);
    expect(tenDayDecisionSchema.safeParse({ ...ok, reason: "kurz" }).success).toBe(false);
  });
  it("Kategorie-Richtung WITHDRAWAL vorhanden", () => {
    expect(CATEGORY_DIRECTIONS).toContain("WITHDRAWAL");
  });
});

describe("USt-Jahreseinstellungen, ZM, Meldung markieren", () => {
  it("Sondervorauszahlung 0..int4", () => {
    expect(fiscalYearVatSchema.safeParse({ vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 0 }).success).toBe(true);
    expect(fiscalYearVatSchema.safeParse({ vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: -1 }).success).toBe(false);
    expect(fiscalYearVatSchema.safeParse({ vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 123_456 }).success).toBe(false);
    expect(fiscalYearVatSchema.safeParse({ vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 123_400 }).success).toBe(true);
    expect(fiscalYearVatSchema.safeParse({ vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 2_147_483_648 }).success).toBe(false);
    expect(fiscalYearVatSchema.safeParse({ vatPeriod: "WEEK", permanentExtension: false }).success).toBe(false);
    expect(zmPeriodSchema.safeParse({ zmPeriod: "QUARTER" }).success).toBe(true);
    expect(zmPeriodSchema.safeParse({ zmPeriod: "NONE" }).success).toBe(false);
  });
  it("Markieren verlangt confirm: true", () => {
    const ok = { kind: "USTVA", year: 2026, periodKey: "03", valuesSha256: HASH, confirm: true, idempotencyKey: KEY };
    expect(snapshotMarkSchema.safeParse(ok).success).toBe(true);
    expect(snapshotMarkSchema.safeParse({ ...ok, confirm: false }).success).toBe(false);
    expect(snapshotMarkSchema.safeParse({ ...ok, confirm: undefined }).success).toBe(false);
    expect(snapshotMarkSchema.safeParse({ ...ok, kind: "GEWST" }).success).toBe(false);
  });
});
