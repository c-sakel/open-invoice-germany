import { describe, it, expect } from "vitest";
import { capRoundingExcess, deductionsFor, exceededBucket, fitSplitsToRest, splitByTaxRate, type BilledNets } from "@/lib/pricing/partial";
import type { RateBucket } from "@/lib/pricing/allocate";
import { taxOf } from "@/lib/tax-rate";

const bucket = (taxRate: number, netCents: number, taxCategory = "S"): RateBucket => ({ key: `${taxCategory}:${taxRate}`, taxRate, taxCategory, netCents });
const billed = (count: number, nets: Record<string, number>): BilledNets => ({ count, netByKey: new Map(Object.entries(nets)) });

/** Stellt nacheinander Prozent-Rechnungen aus und liefert die Nettosumme je Satz. */
function billAll(buckets: RateBucket[], shares: number[]): Map<string, number> {
  const nets = new Map<string, number>();
  shares.forEach((permille, i) => {
    const before = { netByKey: nets, count: i };
    const splits = fitSplitsToRest(buckets, splitByTaxRate(buckets, { permille }), { permille }, before, i === shares.length - 1);
    expect(exceededBucket(buckets, splits, before)).toBeNull();
    for (const s of splits) {
      expect(s.taxCents).toBe(taxOf(s.netCents, s.taxRate));
      nets.set(s.key, (nets.get(s.key) ?? 0) + s.netCents);
    }
  });
  return nets;
}

describe("fitSplitsToRest", () => {
  it("Prozent-Rechnungen, die 100 % ergeben, treffen das Netto je Satz genau (alle Betraege 1..400 Cent, zwei Saetze)", () => {
    for (let net = 1; net <= 400; net += 1) {
      for (const shares of [[300, 300, 400], [500, 500], [333, 333, 334], [125, 125, 125, 125, 500]]) {
        const buckets = [bucket(19, net), bucket(25.5, 401 - net)];
        const nets = billAll(buckets, shares);
        expect([nets.get("S:19"), nets.get("S:25.5")]).toEqual([net, 401 - net]);
      }
    }
  });

  it("Festbetrag nutzt den Rest des Satzes, der noch Platz hat; ohne Platz bleibt der Anteil und wird abgelehnt", () => {
    const buckets = [bucket(19, 10_000), bucket(7, 10_000)];
    const before = billed(1, { "S:19": 10_000 });
    const fit = (amountCents: number) => fitSplitsToRest(buckets, splitByTaxRate(buckets, { amountCents }), { amountCents }, before, false);
    expect(fit(6_000).map((s) => s.netCents)).toEqual([0, 6_000]);
    expect(exceededBucket(buckets, fit(10_001), before)).toMatchObject({ key: "S:19", sourceNetCents: 10_000 });
  });

  it("eine echte Ueberschreitung wird nicht gekappt", () => {
    const buckets = [bucket(19, 10_000)];
    const before = billed(1, { "S:19": 6_000 });
    const splits = fitSplitsToRest(buckets, splitByTaxRate(buckets, { permille: 500 }), { permille: 500 }, before, false);
    expect(splits[0].netCents).toBe(5_000);
    expect(exceededBucket(buckets, splits, before)).toEqual({ key: "S:19", billedNetCents: 11_000, sourceNetCents: 10_000 });
  });
});

describe("capRoundingExcess", () => {
  const row = (netCents: number, taxRate = 19) => ({ taxRate, taxCategory: "S", netCents, taxCents: taxOf(netCents, taxRate), grossCents: netCents + taxOf(netCents, taxRate) });

  it("2 x 50 % auf 10,01 EUR: Zahlbetrag 0 statt Ablehnung", () => {
    const final = [bucket(19, 1001)];
    const sum = deductionsFor(final, capRoundingExcess(final, [row(501), row(501)]));
    expect([sum.totalRemainingNetCents, sum.totalRemainingTaxCents, sum.totalRemainingGrossCents]).toEqual([0, 0, 0]);
  });

  it("mehr als 1 Cent je Abschlag bleibt eine Ablehnung, Eingabe bleibt unveraendert", () => {
    const final = [bucket(19, 1000)];
    const rows = [row(501), row(502)];
    expect(() => deductionsFor(final, capRoundingExcess(final, rows))).toThrow(/übersteigt die Gesamtleistung/);
    capRoundingExcess([bucket(19, 1002)], rows);
    expect(rows).toEqual([row(501), row(502)]);
  });
});
