/** Zeiten: Rundung Minuten -> tausendstel Stunden -> Cent, Stoppuhr, Anzeige. */
import { describe, expect, it } from "vitest";
import { durationLabel, elapsedMinutes, hoursMilli, timeCents } from "@/domain/time/calc";
import { timeEntrySchema } from "@/schemas/time";

describe("Zeiten in Geld", () => {
  it("rundet in zwei festen Schritten wie die Rechnungsposition", () => {
    expect(hoursMilli(20)).toBe(333);
    expect(timeCents(20, 9000)).toBe(2997);
    expect(hoursMilli(1)).toBe(17);
    expect(timeCents(1, 9000)).toBe(153);
    expect(hoursMilli(90)).toBe(1500);
    expect(timeCents(90, 9550)).toBe(14325);
    // genau ,5 Cent: kaufmaennisch auf
    expect(timeCents(30, 101)).toBe(51);
  });
  it("angefangene Minute zählt voll, mindestens eine", () => {
    const t = new Date("2026-05-01T08:00:00.000Z");
    const after = (ms: number) => elapsedMinutes(t, new Date(t.getTime() + ms));
    expect([after(0), after(1), after(60_000), after(60_001), after(-5000)]).toEqual([1, 1, 1, 2, 1]);
  });
  it("Anzeige und Eingabegrenzen", () => {
    expect(durationLabel(95)).toBe("1:35 Std.");
    const base = { customerId: "c", day: "2026-05-01", minutes: 60, activity: "Beratung", rateCents: 9000 };
    expect(timeEntrySchema.safeParse(base).success).toBe(true);
    expect(timeEntrySchema.safeParse({ ...base, minutes: 0 }).success).toBe(false);
    expect(timeEntrySchema.safeParse({ ...base, minutes: 1441 }).success).toBe(false);
    expect(timeEntrySchema.safeParse({ ...base, rateCents: 0 }).success).toBe(false);
    expect(timeEntrySchema.safeParse({ ...base, rateCents: 0, billable: false }).success).toBe(true);
  });
});
