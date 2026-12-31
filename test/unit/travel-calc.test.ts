/** Pauschalen fuer Fahrten und Reisen: gepflegte Saetze, Tage, Essensabzug, Drei-Monats-Hinweis, Eingabepruefung. */
import { describe, expect, it } from "vitest";
import { driveCents, threeMonthHints, tripCents, tripDays, type TripInput } from "@/domain/travel/calc";
import { driveSteps, tripSteps } from "@/domain/travel/describe";
import { renderTravelPdf } from "@/domain/travel/pdf";
import { TRAVEL_RATES, travelRates } from "@/domain/travel/rates";
import { travelEntrySchema } from "@/schemas/travel";

const R = TRAVEL_RATES[2026]!;
const trip = (over: Partial<TripInput> = {}): TripInput => ({ day: "2026-03-02", startTime: "08:00", endDay: "2026-03-02", endTime: "17:00", fullDayCents: 2800, partialDayCents: 1400, meals: {}, ...over });

describe("Pauschalen je Jahr", () => {
  it("2026 und 2027 gepflegt, andere Jahre werden nicht geraten", () => {
    for (const y of [2026, 2027]) expect(travelRates(y)).toMatchObject({ carCents: 30, otherVehicleCents: 20, fullDayCents: 2800, partialDayCents: 1400 });
    expect(travelRates(2025)).toBeNull();
    expect(travelRates(2028)).toBeNull();
  });
});

describe("Fahrt", () => {
  it("volle Kilometer mal Satz, hin und zurück doppelt, anderes Fahrzeug 20 Cent", () => {
    expect(driveCents({ km: 45, roundTrip: true, vehicle: "CAR" }, R)).toBe(2700);
    expect(driveCents({ km: 45, roundTrip: false, vehicle: "CAR" }, R)).toBe(1350);
    expect(driveCents({ km: 45, roundTrip: true, vehicle: "OTHER" }, R)).toBe(1800);
    expect(driveSteps(45, true, "CAR", 2700).replace(/\u00a0/g, " ")).toBe("2 × 45 km = 90 km × 0,30 €");
  });
  it("Kilometer nur ganz und größer 0", () => {
    const base = { kind: "DRIVE", day: "2026-03-02", fromPlace: "A", toPlace: "B", purpose: "Termin" };
    expect(travelEntrySchema.safeParse({ ...base, km: 12.5 }).success).toBe(false);
    expect(travelEntrySchema.safeParse({ ...base, km: 0 }).success).toBe(false);
    expect(travelEntrySchema.safeParse({ ...base, km: 12, day: "2026-02-30" }).success).toBe(false);
    expect(travelEntrySchema.safeParse({ ...base, km: 12 }).success).toBe(true);
  });
});

describe("Reise", () => {
  it("ein Tag: erst über 8 Stunden", () => {
    expect(tripCents(trip({ endTime: "16:00" }))).toBe(0);
    expect(tripCents(trip({ endTime: "16:01" }))).toBe(1400);
  });
  it("mehrere Tage: An- und Abreise klein, dazwischen voll, unabhängig von der Uhrzeit", () => {
    const t = trip({ startTime: "20:00", endDay: "2026-03-05", endTime: "06:00" });
    expect(tripDays(t).map((d) => d.kind)).toEqual(["PARTIAL", "FULL", "FULL", "PARTIAL"]);
    expect(tripCents(t)).toBe(8400);
  });
  it("Sommerzeitwechsel ändert die Tageszahl nicht", () => {
    expect(tripDays(trip({ day: "2026-03-28", endDay: "2026-03-30" })).map((d) => d.day)).toEqual(["2026-03-28", "2026-03-29", "2026-03-30"]);
  });
  it("Essen: 20/40/40 % vom vollen Tagessatz, höchstens bis 0 je Tag", () => {
    const t = trip({ endDay: "2026-03-04", meals: { "2026-03-03": ["B"], "2026-03-04": ["B", "L", "D"] } });
    expect(tripDays(t).map((d) => d.mealCents)).toEqual([0, 560, 1400]);
    expect(tripCents(t)).toBe(1400 + 2240);
    expect(tripSteps(t).map((s) => s.replace(/\u00a0/g, " "))).toEqual(["1 × 28,00 € (voller Tag)", "2 × 14,00 € (An- und Abreise)", "− 19,60 € Essen im Hotel- oder Tagungspreis"]);
  });
  it("Auslandssatz krumm: kaufmännisch auf den Cent", () => {
    expect(tripDays(trip({ fullDayCents: 4703, partialDayCents: 3102, meals: { "2026-03-02": ["B"] } }))[0]).toMatchObject({ mealCents: 941, cents: 2161 });
  });
  it("Teile über den Jahreswechsel: an der Schnittstelle voller Tag", () => {
    expect(tripCents(trip({ day: "2026-12-30", endDay: "2026-12-31", continuesAfter: true }))).toBe(4200);
    expect(tripCents(trip({ day: "2027-01-01", endDay: "2027-01-01", continuesBefore: true }))).toBe(1400);
    expect(tripDays(trip({ day: "2026-12-31", endDay: "2026-12-31", continuesAfter: true }))[0]?.kind).toBe("PARTIAL");
  });
  it("Ende vor Beginn, zu lange Reise und unvollständiges Ausland werden abgelehnt", () => {
    const base = { kind: "TRIP", day: "2026-03-02", startTime: "08:00", endDay: "2026-03-03", endTime: "10:00", toPlace: "Ort", purpose: "Messe" };
    expect(travelEntrySchema.safeParse(base).success).toBe(true);
    expect(travelEntrySchema.safeParse({ ...base, endDay: "2026-03-01" }).success).toBe(false);
    expect(travelEntrySchema.safeParse({ ...base, endDay: "2026-07-01" }).success).toBe(false);
    expect(travelEntrySchema.safeParse({ ...base, foreign: { country: "Musterland", fullDayCents: 0, partialDayCents: 0 } }).success).toBe(false);
  });
});

describe("Drei-Monats-Hinweis", () => {
  const t = (id: string, day: string, endDay = day, place = "Musterstadt") => ({ id, place, day, endDay });
  it("derselbe Ort über drei Monate ohne vier Wochen Pause", () => {
    expect([...threeMonthHints([t("a", "2026-01-12"), t("b", "2026-02-05"), t("c", "2026-03-02"), t("d", "2026-03-25"), t("e", "2026-04-13", "2026-04-13", " musterstadt ")])]).toEqual(["e"]);
  });
  it("vier Wochen Pause oder anderer Ort: kein Hinweis", () => {
    expect(threeMonthHints([t("a", "2026-01-12"), t("b", "2026-03-25"), t("c", "2026-04-13")]).size).toBe(0);
    expect(threeMonthHints([t("a", "2026-01-12"), t("b", "2026-04-13", "2026-04-13", "Anderswo")]).size).toBe(0);
  });
});

describe("Eigenbeleg", () => {
  it("gleiche Eingabe, gleiche Bytes; viele Einträge brechen auf mehrere Seiten um", async () => {
    const row = {
      id: "1", kind: "DRIVE", day: "2026-03-02", endDay: "2026-03-02", startTime: null, endTime: null, fromPlace: "Musterstadt", toPlace: "Beispielort", purpose: "Kundentermin",
      customerName: "Muster AG", km: 45, roundTrip: true, vehicle: "CAR", country: null, fullDayCents: null, partialDayCents: null, mealsJson: null, continuesBefore: false, continuesAfter: false, amountCents: 2700,
    };
    const data = {
      reference: "RK-TEST", rows: Array.from({ length: 40 }, () => row), totalCents: 108_000, sourceNote: "Testquelle",
      issuer: { name: "Muster Studio", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, createdBy: "test", createdAt: new Date("2026-03-31T00:00:00.000Z"),
    };
    const [a, b] = await Promise.all([renderTravelPdf(data), renderTravelPdf(data)]);
    expect(a.equals(b)).toBe(true);
    const raw = (await renderTravelPdf(data, { compress: false })).toString("latin1");
    const pages = raw.match(/\/Type \/Page\b(?!s)/g)?.length ?? 0;
    expect(pages).toBeGreaterThan(2);
    expect(pages).toBeLessThan(8);
  });
});
