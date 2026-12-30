/** Steuersaetze mit Nachkommastellen: exakte Rechnung ueber Basispunkte, Eingabe, Anzeige, Altbestand unveraendert. */
import { describe, it, expect } from "vitest";
import { roundHalfUp, mulDivRoundHalfUp } from "@/lib/money";
import { formatTaxPercent, formatTaxRate, grossOf, isTaxRate, netOfGross, parseTaxRateInput, rateBp, taxOf } from "@/lib/tax-rate";
import { computeTaxBreakdown } from "@/lib/tax";
import { deductionsFor, reconcileNetsForGross, splitByTaxRate, bucketsGrossTotalCents } from "@/lib/pricing/partial";
import { allocateProportional } from "@/lib/pricing/allocate";
import { resolveGrossLines } from "@/lib/pricing/gross";
import { productEndPriceCents, productPriceForScheme } from "@/lib/small-business";
import { taxRateOptions } from "@/lib/editor/constants";
import { docStrings } from "@/lib/i18n/doc";
import { isValidMappingKey } from "@/schemas/datev";

/** Deterministische Betraege: alle kleinen Cent-Werte, dazu grosse und halbe Grenzfaelle. */
const amounts = [...Array.from({ length: 2001 }, (_, i) => i), 9_999, 10_050, 33_333, 99_950, 123_457, 1_000_050, 98_765_432, 2_147_483_647];

describe("ganze Saetze rechnen wie bisher", () => {
  const rates = [0, 1, 5, 7, 10, 16, 19, 20, 21, 25, 27, 99, 100];
  it("Steuer, Brutto und Netto aus Brutto gleichen der alten Formel", () => {
    for (const rate of rates) {
      for (const n of amounts) {
        const oldTax = roundHalfUp((n * rate) / 100);
        const oldGross = roundHalfUp((n * (100 + rate)) / 100);
        if (taxOf(n, rate) !== oldTax || taxOf(-n, rate) !== -oldTax + 0 || grossOf(n, rate) !== oldGross) throw new Error(`Abweichung bei ${n} Cent und ${rate} %`);
        if (netOfGross(n, rate) !== mulDivRoundHalfUp(n, 100, 100 + rate) || netOfGross(n, rate) !== roundHalfUp((n * 100) / (100 + rate))) throw new Error(`Netto weicht ab bei ${n} Cent und ${rate} %`);
        if (netOfGross(n, rate, 1000) !== mulDivRoundHalfUp(n, 100_000, 100 + rate)) throw new Error(`Milli-Netto weicht ab bei ${n} Cent und ${rate} %`);
      }
    }
  });
  it("Bruttoaufteilung ueber zwei Saetze gleicht der alten Gewichtung", () => {
    for (const total of [1, 99, 12_345, 1_234_567, 900_000_001]) {
      const buckets = [
        { key: "a", taxRate: 19, taxCategory: "S", netCents: 700_000_123 },
        { key: "b", taxRate: 7, taxCategory: "S", netCents: 300_000_457 },
      ];
      const old = allocateProportional(total, [700_000_123 * 119, 300_000_457 * 107]).map((g, i) => roundHalfUp((g * 100) / (100 + buckets[i].taxRate)));
      const nets = reconcileNetsForGross(buckets.map((b, i) => ({ netCents: old[i], taxRate: b.taxRate })), total);
      expect(splitByTaxRate(buckets, { amountCents: total, isGross: true }).map((s) => s.netCents)).toEqual(nets);
    }
  });
});

describe("25,5 %", () => {
  it("rundet kaufmaennisch ueber ganze Basispunkte", () => {
    expect(rateBp(25.5)).toBe(2550);
    for (let bp = 0; bp <= 10_000; bp++) if (rateBp(bp / 100) !== bp || !isTaxRate(bp / 100)) throw new Error(`Basispunkte ${bp}`);
    // 1,00 EUR: 25,5 Cent -> 26; 19,99 EUR: 509,745 -> 510; 10,00 EUR: genau 255.
    expect([100, 1999, 1000, -100].map((n) => taxOf(n, 25.5))).toEqual([26, 510, 255, -26]);
    for (const n of amounts) {
      const exact = (BigInt(n) * BigInt(2550) * BigInt(2) + BigInt(10_000)) / BigInt(20_000);
      if (BigInt(taxOf(n, 25.5)) !== exact) throw new Error(`Abweichung bei ${n}`);
    }
  });
  it("Steuergruppen: 25,5 und 25.50 sind derselbe Satz", () => {
    const t = computeTaxBreakdown([
      { lineNetCents: 1999, taxRate: 25.5, taxCategory: "S" },
      { lineNetCents: 1, taxRate: Number("25.50"), taxCategory: "S" },
      { lineNetCents: 1000, taxRate: 19, taxCategory: "S" },
    ]);
    expect(t.breakdown.map((b) => [b.taxRate, b.netCents, b.taxCents])).toEqual([[19, 1000, 190], [25.5, 2000, 510]]);
    expect(t.grossTotalCents).toBe(3700);
  });
  it("Bruttopreis: Zielbrutto wird getroffen oder um hoechstens 1 Cent verfehlt", () => {
    expect(resolveGrossLines([{ quantityMilli: 1000, taxRate: 25.5, taxCategory: "S", unitGrossPriceCents: 2509 }])).toMatchObject({ resultGrossCents: 2509, deviationCents: 0, lines: [{ lineNetCents: 1999 }] });
    for (let g = 1; g <= 5000; g++) {
      const r = resolveGrossLines([{ quantityMilli: 1000, taxRate: 25.5, taxCategory: "S", unitGrossPriceCents: g }]);
      if (Math.abs(r.deviationCents) > 1) throw new Error(`Abweichung ${r.deviationCents} bei ${g}`);
    }
  });
  it("Aufteilung eines Bruttobetrags auf 25,5 % und 7 % trifft die Summe, Abzuege stimmen je Satz", () => {
    const buckets = [
      { key: "a", taxRate: 25.5, taxCategory: "S", netCents: 100_000 },
      { key: "b", taxRate: 7, taxCategory: "S", netCents: 50_000 },
    ];
    expect(bucketsGrossTotalCents(buckets)).toBe(125_500 + 53_500);
    const split = splitByTaxRate(buckets, { amountCents: 60_000, isGross: true });
    expect(split.reduce((s, x) => s + x.grossCents, 0)).toBe(60_000);
    expect(split.every((x) => Number.isInteger(x.netCents) && x.taxCents === taxOf(x.netCents, x.taxRate))).toBe(true);
    const d = deductionsFor(buckets, split);
    expect(d.totalRemainingGrossCents).toBe(179_000 - 60_000);
    expect(d.perRate.map((r) => r.taxRate)).toEqual([25.5, 7]);
  });
  it("Artikelpreis: Endpreis und herausgerechnetes Netto", () => {
    expect(productEndPriceCents({ netPriceCents: 1999, taxRate: 25.5 })).toBe(2509);
    const net = productPriceForScheme({ netPriceCents: 2509, taxRate: 25.5, priceIncludesTax: true }, "REGULAR");
    expect(net).toEqual({ unitNetPriceCents: 1999, unitNetPriceMilliCents: 1_999_203 });
  });
});

describe("Eingabe und Anzeige", () => {
  it("nimmt Komma und Punkt, lehnt mehr als zwei Nachkommastellen ab", () => {
    for (const ok of ["25,5", "25.5", "25,50", "25.50 %", " 25,5% ", "25,500"]) expect(parseTaxRateInput(ok), ok).toBe(25.5);
    expect(parseTaxRateInput("19")).toBe(19);
    expect(parseTaxRateInput("0")).toBe(0);
    for (const bad of ["", "25.555", "25,", ",5", "-1", "101", "100,01", "1e1", "abc", "2 5"]) expect(parseTaxRateInput(bad), bad).toBeNull();
  });
  it("zeigt ganze Saetze unveraendert und Nachkommastellen in der Sprache des Belegs", () => {
    expect([formatTaxRate(19), formatTaxRate(25.5), formatTaxRate(25.5, "en"), formatTaxRate(8.1)]).toEqual(["19", "25,5", "25.5", "8,1"]);
    expect([formatTaxPercent(19), formatTaxPercent(19, "en"), formatTaxPercent(25.5), formatTaxPercent(25.5, "en")]).toEqual(["19%", "19%", "25,5\u00a0%", "25.5%"]);
    expect(docStrings("de").totals.taxRow(19)).toBe("zzgl. 19% USt");
    expect(docStrings("de").totals.taxRow(25.5)).toBe("zzgl. 25,5\u00a0% USt");
    expect(docStrings("en").totals.taxRow(25.5)).toBe("plus 25.5% VAT");
    expect(taxRateOptions([19, 25.5])).toEqual([{ value: 25.5, label: "25,5\u00a0%" }, { value: 19, label: "19%" }, { value: 0, label: "0%" }]);
  });
  it("DATEV-Zuordnung: Schluessel nur in der Schreibweise, die der Export bildet", () => {
    for (const ok of ["0", "19", "25.5", "0.5", "100"]) expect(isValidMappingKey("REVENUE", `REGULAR|S|${ok}`), ok).toBe(true);
    for (const bad of ["25.50", "25,5", "25.555", "101", "", "019"]) expect(isValidMappingKey("REVENUE", `REGULAR|S|${bad}`), bad).toBe(false);
  });
});
