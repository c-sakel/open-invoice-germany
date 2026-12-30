/** Phase 12c, Task 5 — Steuersatz-Liste: Zod, Normalisierung, TaxRate-Lockerung. */
import { describe, it, expect } from "vitest";
import { taxRatesSchema, normalizeTaxRates, documentSettingsInputSchema } from "@/schemas/quote-share";
import { TaxRate } from "@/schemas";

describe("taxRatesSchema (Phase 12c)", () => {
  it("Default ist [19,7,0]", () => {
    expect(documentSettingsInputSchema.parse({}).taxRates).toEqual([19, 7, 0]);
  });
  it("1..30 Eintraege, 0..100, hoechstens 2 Nachkommastellen", () => {
    for (const bad of [[], Array.from({ length: 31 }, (_, i) => i), [101], [-1], [25.555], ["19"]]) {
      expect(taxRatesSchema.safeParse(bad).success).toBe(false);
    }
    expect(taxRatesSchema.parse([19, 7, 0])).toEqual([19, 7, 0]);
    expect(taxRatesSchema.parse([25.5, 5.5, 0])).toEqual([25.5, 5.5, 0]);
    expect(taxRatesSchema.parse(Array.from({ length: 30 }, (_, i) => i))).toHaveLength(30);
  });
  it("normalizeTaxRates dedupliziert und sortiert aufsteigend", () => {
    expect(normalizeTaxRates([19, 19, 7])).toEqual([7, 19]);
    expect(normalizeTaxRates([0, 19, 7])).toEqual([0, 7, 19]);
  });
});

describe("TaxRate ist keine Union mehr", () => {
  it("akzeptiert Saetze 0..100 mit hoechstens zwei Nachkommastellen", () => {
    for (const ok of [0, 0.01, 7, 10, 19, 25.5, 8.1, 100]) expect(TaxRate.parse(ok)).toBe(ok);
    for (const bad of [-1, 101, 25.555, 100.01, Number.NaN]) expect(TaxRate.safeParse(bad).success).toBe(false);
  });
});
