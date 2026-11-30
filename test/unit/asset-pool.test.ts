/** GWG, Sammelposten, Poolwahl: Grenzen, Fünftel, Verteilung nach größtem Rest. */
import { describe, expect, it } from "vitest";
import {
  assertMethodLimits,
  assertPoolElection,
  gwgAmount,
  poolAssetSchedule,
  poolAssetSchedules,
  poolSchedule,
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

describe("Sammelposten je Gut kumuliert", () => {
  it("3 × 333,33: je Gut 66,67/66,66/66,67/66,66/66,67, Pool 200,01/199,98/200,01/199,98/200,01 (Σ 999,99)", () => {
    const assets = [1, 2, 3].map((number) => ({ number, costCents: 33_333 }));
    for (const g of poolAssetSchedules(assets, 2026)) {
      expect(g.years.map((y) => y.amountCents)).toEqual([6_667, 6_666, 6_667, 6_666, 6_667]);
      expect(sum(g.years.map((y) => y.amountCents))).toBe(33_333);
    }
    const pool = poolSchedule(assets, 2026);
    expect(pool).toEqual([
      { year: 2026, amountCents: 20_001 },
      { year: 2027, amountCents: 19_998 },
      { year: 2028, amountCents: 20_001 },
      { year: 2029, amountCents: 19_998 },
      { year: 2030, amountCents: 20_001 },
    ]);
    expect(sum(pool.map((x) => x.amountCents))).toBe(99_999);
  });
  it("Eigenschaft: Σ je Gut = AK, nie negativ, 5 Jahre ab Poolyear", () => {
    for (const cost of [1, 2, 3, 4, 5, 6, 25_001, 33_333, 99_999, 100_000]) {
      const s = poolAssetSchedule(cost, 2026);
      expect(s).toHaveLength(5);
      expect(sum(s.map((x) => x.amountCents))).toBe(cost);
      s.forEach((x, i) => {
        expect(x.amountCents).toBeGreaterThanOrEqual(0);
        expect(x.year).toBe(2026 + i);
      });
    }
  });
  it("Pool = Σ Güter; abgegangene bleiben, stornierte entfallen ganz bzw. ab Stornojahr ohne Umverteilung", () => {
    const base = [
      { number: 2, costCents: 30_000 },
      { number: 1, costCents: 30_000, disposed: true },
    ];
    expect(poolSchedule(base, 2026).map((x) => x.amountCents)).toEqual([12_000, 12_000, 12_000, 12_000, 12_000]);
    expect(poolSchedule([...base, { number: 3, costCents: 50_000, cancelled: true }], 2026)).toEqual(poolSchedule(base, 2026));
    const late = poolSchedule([...base, { number: 3, costCents: 50_000, cancelledFromYear: 2028 }], 2026).map((x) => x.amountCents);
    expect(late).toEqual([22_000, 22_000, 12_000, 12_000, 12_000]);
    expect(poolAssetSchedules(base, 2026).map((g) => g.number)).toEqual([1, 2]);
  });
  it("int4: über 2.147.483.647 Cent -> Fehler", () => {
    expect(codeOf(() => assertMethodLimits("LINEAR", 2_147_483_648))).toBe("ASSET_LIMIT");
    expect(codeOf(() => assertMethodLimits("LINEAR", 2_147_483_647))).toBeNull();
    expect(() => poolAssetSchedule(2_147_483_648, 2026)).toThrow(RangeError);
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
    expect(codeOf(() => assertPoolElection(2026, "LINEAR", 40_000, [gwgBig]))).toBeNull();
    expect(codeOf(() => assertPoolElection(2027, "LINEAR", 40_000, [pool]))).toBeNull();
  });
  it("§ 6 Abs. 2a S. 5 EStG: Pool-Jahr sperrt LINEAR über 250,00 bis 1.000,00 und umgekehrt", () => {
    expect(codeOf(() => assertPoolElection(2026, "LINEAR", 60_000, [pool]))).toBe("POOL_ELECTION_CONFLICT");
    expect(codeOf(() => assertPoolElection(2026, "LINEAR", 100_000, [pool]))).toBe("POOL_ELECTION_CONFLICT");
    expect(codeOf(() => assertPoolElection(2026, "POOL", 40_000, [{ year: 2026, method: "LINEAR", costCents: 90_000 }]))).toBe("POOL_ELECTION_CONFLICT");
  });
  it("LINEAR bis 250,00 oder über 1.000,00 und stornierte LINEAR-Güter kollidieren nicht", () => {
    expect(codeOf(() => assertPoolElection(2026, "LINEAR", 25_000, [pool]))).toBeNull();
    expect(codeOf(() => assertPoolElection(2026, "LINEAR", 100_001, [pool]))).toBeNull();
    expect(codeOf(() => assertPoolElection(2026, "POOL", 40_000, [{ year: 2026, method: "LINEAR", costCents: 150_000 }]))).toBeNull();
    expect(codeOf(() => assertPoolElection(2026, "POOL", 40_000, [{ year: 2026, method: "LINEAR", costCents: 90_000, cancelled: true }]))).toBeNull();
  });
});
