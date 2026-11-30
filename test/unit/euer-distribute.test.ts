import { describe, expect, it } from "vitest";
import { distributeCumulative, standAt, sumCents } from "@/domain/accounting/report/euer/distribute";

describe("EÜR: kumulierte Verteilung (D2 c)", () => {
  it("Stand bei P = T ist exakt die Basis, bei P = 0 null", () => {
    expect(standAt([10000, 1900], 11900, 11900)).toEqual([10000, 1900]);
    expect(standAt([10000, 1900], 11900, 0)).toEqual([0, 0]);
  });

  it("Teilzahlungen 50/50/19 erhalten Stand-Differenzen mit größtem Rest, Summe exakt die Basis", () => {
    const steps = distributeCumulative([10000, 1900], 11900, [5000, 5000, 1900]);
    expect(steps.map((s) => s.shares)).toEqual([
      [4202, 798],
      [4201, 799],
      [1597, 303],
    ]);
    expect(steps.every((s) => s.overpaid === 0)).toBe(true);
    expect(steps.reduce((a, s) => a + s.shares[0], 0)).toBe(10000);
    expect(steps.reduce((a, s) => a + s.shares[1], 0)).toBe(1900);
  });

  it("ist kumuliert: Stand hängt nur vom Gesamtbetrag ab, nicht von der Stückelung", () => {
    const a = distributeCumulative([7001, 333, 2666], 10000, [1234, 4321, 4445]);
    const b = distributeCumulative([7001, 333, 2666], 10000, [5555, 4445]);
    const sumA = [0, 1, 2].map((k) => a[0].shares[k] + a[1].shares[k]);
    expect(sumA).toEqual(b[0].shares);
    expect(standAt([7001, 333, 2666], 10000, 5555)).toEqual(b[0].shares);
  });

  it("negative Zahlung (Gegenbuchung) mindert den Stand", () => {
    const steps = distributeCumulative([10000, 1900], 11900, [11900, -11900, 5000]);
    expect(steps[0].shares).toEqual([10000, 1900]);
    expect(steps[1].shares).toEqual([-10000, -1900]);
    expect(steps[2].shares).toEqual(standAt([10000, 1900], 11900, 5000));
  });

  it("Überzahlung P > T: Überschuss als overpaid, Rückzahlung mindert zuerst den Überschuss", () => {
    const steps = distributeCumulative([10000, 1900], 11900, [12000, -100]);
    expect(steps[0]).toEqual({ shares: [10000, 1900], overpaid: 100 });
    expect(steps[1]).toEqual({ shares: [0, 0], overpaid: -100 });
  });

  it("T = 0: alles ist Überschuss", () => {
    expect(distributeCumulative([0, 0], 0, [500])).toEqual([{ shares: [0, 0], overpaid: 500 }]);
  });

  it("gemischte Vorzeichen der Basis (Abzüge) bleiben exakt", () => {
    const steps = distributeCumulative([60000, -1000, 11400], 70400, [30000, 40400]);
    const total = [0, 1, 2].map((k) => steps[0].shares[k] + steps[1].shares[k]);
    expect(total).toEqual([60000, -1000, 11400]);
    expect(steps[0].shares.reduce((a, b) => a + b, 0)).toBe(30000);
  });

  it("große Beträge (Produkt über 2^53) laufen exakt über BigInt", () => {
    const w = [2_000_000_000, 147_483_647];
    const t = 2_147_483_647;
    const s = standAt(w, t, 1_073_741_823);
    expect(s.reduce((a, b) => a + b, 0)).toBe(1_073_741_823);
    expect(Math.abs(s[0] - (2_000_000_000 * 1_073_741_823) / t)).toBeLessThan(1);
  });

  it("verlangt Σ Basis = T und ganze Cent", () => {
    expect(() => standAt([100, 19], 120, 50)).toThrow(RangeError);
    expect(() => distributeCumulative([100], 100, [1.5])).toThrow(RangeError);
  });

  it("sumCents rechnet exakt und lehnt unsichere Summen ab", () => {
    expect(sumCents([1, 2, -3, 400])).toBe(400);
    expect(sumCents([Number.MAX_SAFE_INTEGER, 5, -10])).toBe(Number.MAX_SAFE_INTEGER - 5);
    expect(() => sumCents([Number.MAX_SAFE_INTEGER, 5])).toThrow(RangeError);
  });
});
