/** GWG, Sammelposten, Poolwahl: Grenzen, Fünftel, Verteilung nach größtem Rest. */
import { describe, expect, it } from "vitest";
import {
  assertMethodLimits,
  assertPoolElection,
  distributePoolYear,
  gwgAmount,
  poolSchedule,
  poolTotalCents,
} from "@/domain/accounting/asset/pool";
import { AccountingError } from "@/domain/accounting/errors";

const codeOf = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof AccountingError ? e.code : "OTHER";
  }
};
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("GWG", () => {
  it("800,00 ok, 800,01 -> ASSET_LIMIT", () => {
    expect(codeOf(() => assertMethodLimits("GWG", 80_000))).toBeNull();
    expect(codeOf(() => assertMethodLimits("GWG", 80_001))).toBe("ASSET_LIMIT");
  });
  it("voll im Anschaffungsjahr", () => {
    expect(gwgAmount(80_000)).toBe(80_000);
    expect(codeOf(() => gwgAmount(80_001))).toBe("ASSET_LIMIT");
  });
});

describe("Sammelposten Grenzen", () => {
  it("250,00 -> ASSET_LIMIT, 250,01 ok, 1.000,00 ok, 1.000,01 -> ASSET_LIMIT", () => {
    expect(codeOf(() => assertMethodLimits("POOL", 25_000))).toBe("ASSET_LIMIT");
    expect(codeOf(() => assertMethodLimits("POOL", 25_001))).toBeNull();
    expect(codeOf(() => assertMethodLimits("POOL", 100_000))).toBeNull();
    expect(codeOf(() => assertMethodLimits("POOL", 100_001))).toBe("ASSET_LIMIT");
  });
  it("LINEAR ohne Betragsgrenze, aber nur positive ganze Cent", () => {
    expect(codeOf(() => assertMethodLimits("LINEAR", 99_999_999))).toBeNull();
    expect(codeOf(() => assertMethodLimits("LINEAR", 0))).toBe("ASSET_LIMIT");
    expect(codeOf(() => assertMethodLimits("LINEAR", 1.5))).toBe("ASSET_LIMIT");
  });
});

describe("poolSchedule", () => {
  it("3 × 333,33: Fünftel kumuliert 200,00/200,00/199,99/200,00/200,00, Σ = 999,99", () => {
    const s = poolSchedule(99_999, 2026);
    expect(s).toEqual([
      { year: 2026, amountCents: 20_000 },
      { year: 2027, amountCents: 20_000 },
      { year: 2028, amountCents: 19_999 },
      { year: 2029, amountCents: 20_000 },
      { year: 2030, amountCents: 20_000 },
    ]);
    expect(sum(s.map((x) => x.amountCents))).toBe(99_999);
  });
  it("Eigenschaften: Σ = Pool, nie negativ, 5 Jahre", () => {
    for (const total of [1, 2, 3, 4, 5, 6, 25_001, 99_999, 100_000, 345_677]) {
      const s = poolSchedule(total, 2026);
      expect(s).toHaveLength(5);
      expect(sum(s.map((x) => x.amountCents))).toBe(total);
      s.forEach((x, i) => {
        expect(x.amountCents).toBeGreaterThanOrEqual(0);
        expect(x.year).toBe(2026 + i);
      });
    }
  });
});

describe("distributePoolYear", () => {
  const three = [
    { number: 3, costCents: 33_333 },
    { number: 1, costCents: 33_333 },
    { number: 2, costCents: 33_333 },
  ];
  it("Σ der Güter = Jahresbetrag, deterministisch nach Anlagennummer", () => {
    const r = distributePoolYear(19_999, three);
    expect(sum(r.map((x) => x.amountCents))).toBe(19_999);
    expect(r.map((x) => x.number)).toEqual([1, 2, 3]);
    expect(r.map((x) => x.amountCents)).toEqual([6_667, 6_666, 6_666]);
  });
  it("Reihenfolge der Eingabe ändert das Ergebnis nicht", () => {
    const a = distributePoolYear(19_999, three);
    const b = distributePoolYear(19_999, [...three].reverse());
    expect(b).toEqual(a);
  });
  it("größter Rest zuerst", () => {
    const r = distributePoolYear(100, [
      { number: 1, costCents: 30_000 },
      { number: 2, costCents: 60_000 },
      { number: 3, costCents: 10_000 },
    ]);
    expect(r.map((x) => x.amountCents)).toEqual([30, 60, 10]);
    const r2 = distributePoolYear(10, [
      { number: 1, costCents: 26_000 },
      { number: 2, costCents: 26_000 },
      { number: 3, costCents: 48_000 },
    ]);
    // 2,6 / 2,6 / 4,8 -> Floors 2/2/4, Rest 2: größte Reste 0,8 (Nr. 3) und 0,6 (Nr. 1)
    expect(r2.map((x) => x.amountCents)).toEqual([3, 2, 5]);
  });
  it("stornierte Güter zählen nicht, abgegangene weiter", () => {
    const r = distributePoolYear(10_000, [
      { number: 1, costCents: 30_000 },
      { number: 2, costCents: 30_000, cancelled: true },
      { number: 3, costCents: 30_000, disposed: true },
    ]);
    expect(r.map((x) => x.number)).toEqual([1, 3]);
    expect(r.map((x) => x.amountCents)).toEqual([5_000, 5_000]);
    expect(poolTotalCents([{ number: 1, costCents: 30_000 }, { number: 2, costCents: 30_000, cancelled: true }, { number: 3, costCents: 30_000, disposed: true }])).toBe(60_000);
  });
  it("kein Gut: Betrag 0 ok, sonst Fehler", () => {
    expect(distributePoolYear(0, [])).toEqual([]);
    expect(() => distributePoolYear(5, [])).toThrow(RangeError);
  });
  it("Eigenschaft: Summe exakt, nie negativ, Abweichung vom Idealanteil unter 1 Cent", () => {
    const assets = [
      { number: 4, costCents: 25_001 },
      { number: 7, costCents: 99_999 },
      { number: 9, costCents: 33_333 },
      { number: 11, costCents: 100_000 },
    ];
    const totalCost = sum(assets.map((a) => a.costCents));
    for (let amount = 0; amount <= 500; amount++) {
      const r = distributePoolYear(amount, assets);
      expect(sum(r.map((x) => x.amountCents))).toBe(amount);
      r.forEach((x, i) => {
        expect(x.amountCents).toBeGreaterThanOrEqual(0);
        const ideal = (amount * (assets[i]?.costCents ?? 0)) / totalCost;
        expect(Math.abs(x.amountCents - ideal)).toBeLessThan(1);
      });
    }
  });
});

describe("assertPoolElection", () => {
  const gwgBig = { year: 2026, method: "GWG" as const, costCents: 50_000 };
  const gwgSmall = { year: 2026, method: "GWG" as const, costCents: 20_000 };
  const pool = { year: 2026, method: "POOL" as const, costCents: 40_000 };

  it("Pool im Jahr mit GWG über 250,00 -> Konflikt", () => {
    expect(codeOf(() => assertPoolElection(2026, "POOL", 40_000, [gwgBig]))).toBe("POOL_ELECTION_CONFLICT");
  });
  it("GWG über 250,00 im Jahr mit Pool -> Konflikt", () => {
    expect(codeOf(() => assertPoolElection(2026, "GWG", 50_000, [pool]))).toBe("POOL_ELECTION_CONFLICT");
  });
  it("GWG bis 250,00 im Pool-Jahr erlaubt (und umgekehrt)", () => {
    expect(codeOf(() => assertPoolElection(2026, "GWG", 25_000, [pool]))).toBeNull();
    expect(codeOf(() => assertPoolElection(2026, "POOL", 40_000, [gwgSmall]))).toBeNull();
  });
  it("anderes Jahr, gleiche Methode, stornierte Güter und LINEAR kollidieren nicht", () => {
    expect(codeOf(() => assertPoolElection(2027, "POOL", 40_000, [gwgBig]))).toBeNull();
    expect(codeOf(() => assertPoolElection(2026, "POOL", 40_000, [pool]))).toBeNull();
    expect(codeOf(() => assertPoolElection(2026, "POOL", 40_000, [{ ...gwgBig, cancelled: true }]))).toBeNull();
    expect(codeOf(() => assertPoolElection(2026, "LINEAR", 40_000, [gwgBig, pool]))).toBeNull();
  });
});
