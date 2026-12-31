import { describe, expect, it } from "vitest";
import { buildWeeks, forecastWeeks, type ForecastItem } from "@/domain/forecast/weeks";

const item = (day: string, cents: number, label = "x"): ForecastItem => ({ kind: "INVOICE", day, label, note: null, href: "/", cents });

describe("Geldvorschau: Wochen", () => {
  it("erste Woche bis Sonntag, dann volle Wochen, mindestens drei Monate, lueckenlos", () => {
    const weeks = forecastWeeks("2026-03-11"); // Mittwoch
    expect(weeks[0]).toEqual({ from: "2026-03-11", to: "2026-03-15" });
    expect(weeks[1]).toEqual({ from: "2026-03-16", to: "2026-03-22" });
    expect(weeks.at(-1)!.to >= "2026-06-10").toBe(true);
    expect(weeks).toHaveLength(14);
    expect(forecastWeeks("2026-03-15")[0]).toEqual({ from: "2026-03-15", to: "2026-03-15" });
    expect(forecastWeeks("2026-03-16")[0]).toEqual({ from: "2026-03-16", to: "2026-03-22" });
  });

  it("schreibt den Stand fort; jeder Posten zaehlt genau einmal, ausserhalb liegende gar nicht", () => {
    const weeks = buildWeeks("2026-03-11", 10_000, [item("2026-03-15", -4_000, "b"), item("2026-03-15", 1_000, "a"), item("2026-03-16", -9_000), item("2026-03-10", 99), item("2027-01-01", 99)]);
    expect(weeks[0]).toMatchObject({ inCents: 1_000, outCents: 4_000, endCents: 7_000 });
    expect(weeks[0]!.items.map((i) => i.label)).toEqual(["a", "b"]);
    expect(weeks[1]).toMatchObject({ inCents: 0, outCents: 9_000, endCents: -2_000 });
    expect(weeks.at(-1)!.endCents).toBe(-2_000);
  });
});
