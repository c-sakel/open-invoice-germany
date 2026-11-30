/** AfA-Rechenkern: linear monatsgenau, Altbestand, Abgang, Buchwert und AVEÜR-Summen. */
import { describe, expect, it } from "vitest";
import {
  aveurGroupTotals,
  bookValueAt,
  disposalAfa,
  linearSchedule,
  openingSchedule,
  type AssetEventFact,
} from "@/domain/accounting/asset/schedule";
import { AccountingError } from "@/domain/accounting/errors";
import { berlinMidnight } from "@/lib/berlin-time";

const amounts = (s: { years: { year: number; amountCents: number }[] }) => s.years.map((y) => y.amountCents);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("linearSchedule", () => {
  it("1.200,00 über 36 Monate ab März: 333,33 / 400,00 / 400,00 / 66,67", () => {
    const s = linearSchedule({ costCents: 120_000, startMonth: { year: 2026, month: 3 }, usefulLifeMonths: 36 });
    expect(s.years).toEqual([
      { year: 2026, amountCents: 33_333 },
      { year: 2027, amountCents: 40_000 },
      { year: 2028, amountCents: 40_000 },
      { year: 2029, amountCents: 6_667 },
    ]);
    expect(sum(amounts(s))).toBe(120_000);
  });

  it("Anschaffung im Dezember zählt ein voller Monat", () => {
    const s = linearSchedule({ costCents: 120_000, startMonth: { year: 2026, month: 12 }, usefulLifeMonths: 12 });
    expect(s.years[0]).toEqual({ year: 2026, amountCents: 10_000 });
    expect(s.years[1]).toEqual({ year: 2027, amountCents: 110_000 });
  });

  it("Nutzungsdauer 1 Monat: voll im ersten Monat", () => {
    const s = linearSchedule({ costCents: 5_000, startMonth: { year: 2026, month: 6 }, usefulLifeMonths: 1 });
    expect(s.years).toEqual([{ year: 2026, amountCents: 5_000 }]);
  });

  it("lehnt ungültige Eingaben ab", () => {
    expect(() => linearSchedule({ costCents: 0, startMonth: { year: 2026, month: 1 }, usefulLifeMonths: 12 })).toThrow(RangeError);
    expect(() => linearSchedule({ costCents: 100, startMonth: { year: 2026, month: 13 }, usefulLifeMonths: 12 })).toThrow(RangeError);
    expect(() => linearSchedule({ costCents: 100, startMonth: { year: 2026, month: 1 }, usefulLifeMonths: 0 })).toThrow(RangeError);
  });

  it("Eigenschaften: Σ = AK, nie negativ, kumuliert monoton, Jahre lückenlos", () => {
    for (const cost of [1, 7, 99, 33_333, 120_000, 2_499_999]) {
      for (const life of [1, 2, 7, 12, 36, 60, 97, 600]) {
        for (const month of [1, 3, 12]) {
          const s = linearSchedule({ costCents: cost, startMonth: { year: 2026, month }, usefulLifeMonths: life });
          expect(sum(amounts(s))).toBe(cost);
          s.years.forEach((y, i) => {
            expect(y.amountCents).toBeGreaterThanOrEqual(0);
            expect(y.year).toBe(2026 + i);
          });
          let cum = 0;
          for (const y of s.years) {
            const next = cum + y.amountCents;
            expect(next).toBeGreaterThanOrEqual(cum);
            expect(next).toBeLessThanOrEqual(cost);
            cum = next;
          }
        }
      }
    }
  });
});

describe("int4", () => {
  it("Grenze 2.147.483.647 mal 600 Monate rechnet exakt, darüber Fehler", () => {
    const s = linearSchedule({ costCents: 2_147_483_647, startMonth: { year: 2026, month: 1 }, usefulLifeMonths: 600 });
    expect(sum(amounts(s))).toBe(2_147_483_647);
    expect(() => linearSchedule({ costCents: 2_147_483_648, startMonth: { year: 2026, month: 1 }, usefulLifeMonths: 12 })).toThrow(RangeError);
  });
});

describe("openingSchedule", () => {
  it("Altbestand 500,00 mit 7 Monaten ab September: Sep–Dez 4/7, Rest 3/7", () => {
    const s = openingSchedule({ bookValueCents: 50_000, startMonth: { year: 2026, month: 9 }, remainingMonths: 7 });
    expect(s.years).toEqual([
      { year: 2026, amountCents: 28_571 },
      { year: 2027, amountCents: 21_429 },
    ]);
    expect(sum(amounts(s))).toBe(50_000);
  });

  it("Eigenschaft: Σ = Restbuchwert", () => {
    for (const bv of [1, 333, 50_000, 999_999]) {
      for (const rem of [1, 5, 7, 24, 600]) {
        const s = openingSchedule({ bookValueCents: bv, startMonth: { year: 2026, month: 5 }, remainingMonths: rem });
        expect(sum(amounts(s))).toBe(bv);
      }
    }
  });
});

describe("disposalAfa", () => {
  const s = linearSchedule({ costCents: 120_000, startMonth: { year: 2026, month: 3 }, usefulLifeMonths: 36 });

  it("Abgang im Mai des Anschaffungsjahres: 3 Monate AfA, Restbuchwert 1.100,00", () => {
    const d = disposalAfa(s, { year: 2026, month: 5 });
    expect(d.years).toEqual([{ year: 2026, amountCents: 10_000 }]);
    expect(d.afaTotalCents).toBe(10_000);
    expect(d.bookValueCents).toBe(110_000);
  });

  it("Abgang im Folgejahr: volles Vorjahr + Teil des Abgangsjahres", () => {
    const d = disposalAfa(s, { year: 2027, month: 6 });
    // kumuliert bis Juni 2027: 16 Monate = 1200 * 16/36 = 533,33
    expect(d.afaTotalCents).toBe(53_333);
    expect(d.years).toEqual([
      { year: 2026, amountCents: 33_333 },
      { year: 2027, amountCents: 20_000 },
    ]);
    expect(d.bookValueCents).toBe(66_667);
  });

  it("Abgang nach Ende der Nutzungsdauer: Restbuchwert 0", () => {
    const d = disposalAfa(s, { year: 2031, month: 1 });
    expect(d.afaTotalCents).toBe(120_000);
    expect(d.bookValueCents).toBe(0);
    expect(sum(d.years.map((y) => y.amountCents))).toBe(120_000);
  });

  it("Abgang vor dem Anschaffungsmonat ist ein Zustandsfehler", () => {
    expect(() => disposalAfa(s, { year: 2026, month: 2 })).toThrow(AccountingError);
  });

  it("Eigenschaft: AfA + Restbuchwert = AK für jeden Abgangsmonat", () => {
    for (let i = 0; i < 60; i++) {
      const dm = { year: 2026 + Math.floor((2 + i) / 12), month: ((2 + i) % 12) + 1 };
      const d = disposalAfa(s, dm);
      expect(d.afaTotalCents + d.bookValueCents).toBe(120_000);
      expect(d.bookValueCents).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("bookValueAt", () => {
  const d = (y: number, m: number, day: number) => berlinMidnight(y, m, day);
  const dep = (id: string, year: number, cents: number): AssetEventFact => ({
    id,
    kind: "DEPRECIATION",
    eventDate: d(year, 12, 31),
    year,
    amountCents: cents,
    reversesEventId: null,
  });
  const asset = { basisCents: 120_000, acquisitionDate: d(2026, 3, 15) };

  it("vor Anschaffung 0, danach Anschaffungskosten abzüglich gebuchter AfA", () => {
    const events = [dep("e1", 2026, 33_333), dep("e2", 2027, 40_000)];
    expect(bookValueAt(asset, events, d(2026, 2, 28))).toBe(0);
    expect(bookValueAt(asset, events, d(2026, 6, 30))).toBe(120_000);
    expect(bookValueAt(asset, events, d(2026, 12, 31))).toBe(86_667);
    expect(bookValueAt(asset, events, d(2027, 12, 31))).toBe(46_667);
  });

  it("gegengebuchte AfA zählt nicht", () => {
    const events: AssetEventFact[] = [
      dep("e1", 2026, 33_333),
      { id: "r1", kind: "REVERSAL", eventDate: d(2027, 1, 5), year: 2026, amountCents: 33_333, reversesEventId: "e1" },
    ];
    expect(bookValueAt(asset, events, d(2027, 3, 1))).toBe(120_000);
  });

  it("nach Abgang oder Storno 0", () => {
    const disposal: AssetEventFact = { id: "x", kind: "DISPOSAL", eventDate: d(2027, 5, 10), year: 2027, amountCents: 1, reversesEventId: null };
    expect(bookValueAt(asset, [dep("e1", 2026, 33_333), disposal], d(2027, 5, 9))).toBe(86_667);
    expect(bookValueAt(asset, [dep("e1", 2026, 33_333), disposal], d(2027, 5, 10))).toBe(0);
    const cancel: AssetEventFact = { id: "c", kind: "CANCEL", eventDate: d(2026, 4, 1), year: null, amountCents: 0, reversesEventId: null };
    expect(bookValueAt(asset, [cancel], d(2026, 12, 31))).toBe(0);
  });

  it("Eigenschaft: nie negativ, mit wachsender AfA monoton fallend", () => {
    const events = [dep("e1", 2026, 33_333), dep("e2", 2027, 40_000), dep("e3", 2028, 40_000), dep("e4", 2029, 6_667)];
    let last = Number.POSITIVE_INFINITY;
    for (let y = 2026; y <= 2030; y++) {
      const v = bookValueAt(asset, events, d(y, 12, 31));
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(last);
      last = v;
    }
    expect(last).toBe(0);
  });
});

describe("aveurGroupTotals", () => {
  const d = (y: number, m: number, day: number) => berlinMidnight(y, m, day);
  const dep = (id: string, year: number, cents: number): AssetEventFact => ({
    id,
    kind: "DEPRECIATION",
    eventDate: d(year, 12, 31),
    year,
    amountCents: cents,
    reversesEventId: null,
  });
  const assets = [
    { group: "OFFICE" as const, basisCents: 120_000, acquisitionDate: d(2026, 3, 15), events: [dep("a1", 2026, 33_333), dep("a2", 2027, 40_000)] },
    {
      group: "VEHICLE" as const,
      basisCents: 300_000,
      acquisitionDate: d(2025, 1, 2),
      events: [
        dep("b1", 2025, 100_000),
        dep("b2", 2026, 50_000),
        { id: "bd", kind: "DISPOSAL" as const, eventDate: d(2026, 8, 1), year: 2026, amountCents: 150_000, reversesEventId: null },
      ],
    },
    { group: "OFFICE" as const, basisCents: 9_999, acquisitionDate: d(2026, 1, 1), events: [{ id: "k", kind: "CANCEL" as const, eventDate: d(2026, 1, 2), year: null, amountCents: 0, reversesEventId: null }] },
  ];

  it("Jahr 2026: Beginn, Zugänge, AfA, Abgänge, Ende je Gruppe", () => {
    const t = aveurGroupTotals(assets, 2026);
    expect(t.OFFICE).toEqual({ beginCents: 0, additionsCents: 120_000, afaCents: 33_333, disposalsCents: 0, endCents: 86_667 });
    expect(t.VEHICLE).toEqual({ beginCents: 200_000, additionsCents: 0, afaCents: 50_000, disposalsCents: 150_000, endCents: 0 });
    expect(t.INTANGIBLE).toEqual({ beginCents: 0, additionsCents: 0, afaCents: 0, disposalsCents: 0, endCents: 0 });
    expect(t.total.endCents).toBe(86_667);
  });

  it("Storno in 2027 (Korrektur, Ruling P11): Gut zählt in keinem Jahr, auch 2026 nicht", () => {
    const cancelled = [
      {
        group: "OFFICE" as const,
        basisCents: 50_000,
        acquisitionDate: d(2026, 5, 1),
        events: [{ id: "k", kind: "CANCEL" as const, eventDate: d(2027, 2, 2), year: null, amountCents: 0, reversesEventId: null }],
      },
    ];
    expect(aveurGroupTotals(cancelled, 2026).OFFICE).toEqual({ beginCents: 0, additionsCents: 0, afaCents: 0, disposalsCents: 0, endCents: 0 });
    expect(aveurGroupTotals(cancelled, 2027).total).toEqual({ beginCents: 0, additionsCents: 0, afaCents: 0, disposalsCents: 0, endCents: 0 });
  });

  it("BGA 3.000,00 (15.11.2026) am 10.01.2027 storniert und neu angelegt, AfA 2026 100,00: Kz 412 = 3.000,00, Kz 416 = 2.900,00", () => {
    const cancelEvent: AssetEventFact = { id: "c", kind: "CANCEL", eventDate: d(2027, 1, 10), year: 2027, amountCents: 0, reversesEventId: null };
    const pair = [
      { group: "OFFICE" as const, basisCents: 300_000, acquisitionDate: d(2026, 11, 15), events: [cancelEvent] },
      { group: "OFFICE" as const, basisCents: 300_000, acquisitionDate: d(2026, 11, 15), events: [dep("n1", 2026, 10_000)] },
    ];
    expect(aveurGroupTotals(pair, 2026).OFFICE).toEqual({ beginCents: 0, additionsCents: 300_000, afaCents: 10_000, disposalsCents: 0, endCents: 290_000 });
    expect(aveurGroupTotals(pair, 2027).OFFICE).toMatchObject({ beginCents: 290_000, additionsCents: 0 });
  });

  it("Altbestand (Übernahme 09/2026, Restbuchwert 500,00): im Übernahmejahr Buchwert zu Beginn, kein Zugang", () => {
    const opening = [{ group: "OFFICE" as const, basisCents: 50_000, acquisitionDate: d(2026, 9, 1), takeover: true, events: [dep("o1", 2026, 28_571)] }];
    expect(aveurGroupTotals(opening, 2026).OFFICE).toEqual({ beginCents: 50_000, additionsCents: 0, afaCents: 28_571, disposalsCents: 0, endCents: 21_429 });
    expect(aveurGroupTotals(opening, 2027).OFFICE).toEqual({ beginCents: 21_429, additionsCents: 0, afaCents: 0, disposalsCents: 0, endCents: 21_429 });
    expect(aveurGroupTotals(opening, 2025).total).toEqual({ beginCents: 0, additionsCents: 0, afaCents: 0, disposalsCents: 0, endCents: 0 });
  });

  it("Ende des Vorjahres = Beginn des Folgejahres; Ende = Buchwert am 31.12.", () => {
    const t26 = aveurGroupTotals(assets, 2026);
    const t27 = aveurGroupTotals(assets, 2027);
    expect(t27.OFFICE.beginCents).toBe(t26.OFFICE.endCents);
    expect(t27.VEHICLE.beginCents).toBe(0);
    for (const y of [2025, 2026, 2027]) {
      const t = aveurGroupTotals(assets, y);
      const sumBv = assets.reduce((a, x) => a + bookValueAt(x, x.events, d(y, 12, 31)), 0);
      expect(t.total.endCents).toBe(sumBv);
    }
  });
});
