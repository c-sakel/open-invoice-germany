import { describe, expect, it } from "vitest";
import { heroMonths, lastMonths, smoothPath, sumMonths } from "@/components/dashboard/hero-data";
import { initials } from "@/components/ui/Avatar";
import type { FinanceOverview } from "@/domain/reporting/finance-overview";

const year = (y: number, income: Record<number, number> = {}, expense: Record<number, number> = {}) =>
  ({
    year: y,
    months: Array.from({ length: 12 }, (_, i) => {
      const incomeNetCents = income[i + 1] ?? 0;
      const expenseNetCents = expense[i + 1] ?? 0;
      return { month: i + 1, incomeNetCents, expenseNetCents, resultCents: incomeNetCents - expenseNetCents };
    }),
  }) as unknown as FinanceOverview;

describe("Kopf der Startseite", () => {
  it("leerer Januar: gezeigt werden die Monate des Vorjahres, nicht eine Null", () => {
    const months = heroMonths(year(2026, { 10: 1000, 12: 5000 }, { 11: 2000 }), year(2027), 1);
    expect(months).toHaveLength(13);
    expect(months.at(-1)?.label).toBe("Januar 2027");
    const shown = lastMonths(months, 12);
    expect(shown.map((m) => m.key)).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(sumMonths(shown)).toEqual({ incomeCents: 6000, expenseCents: 2000, resultCents: 4000 });
  });
  it("laufender Monat mit Betrag zählt mit, höchstens so viele Monate wie gewählt", () => {
    const full = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, 100]));
    const months = heroMonths(year(2026, full), year(2027, { 1: 50, 2: 70 }), 2);
    expect(lastMonths(months, 12)).toHaveLength(12);
    expect(lastMonths(months, 3).map((m) => m.key)).toEqual(["2026-12", "2027-01", "2027-02"]);
  });
  it("ganz ohne Beträge bleiben drei Monate stehen", () => {
    expect(lastMonths(heroMonths(year(2026), year(2027), 1), 12).length).toBeGreaterThanOrEqual(3);
  });
  it("die Linie reicht von Rand zu Rand und enthält nur Zahlen", () => {
    const d = smoothPath([{ x: 40, y: 10 }, { x: 100, y: 50 }], 200);
    expect(d.startsWith("M0 10L40 10C")).toBe(true);
    expect(d.endsWith("L200 50")).toBe(true);
    expect(d).not.toContain("NaN");
    expect(smoothPath([], 200)).toBe("");
  });
});

describe("Anfangsbuchstaben", () => {
  it("ohne Rechtsform, auch bei einem Wort oder nur Zeichen", () => {
    expect(initials("Beispiel Bau GmbH und Co. KG")).toBe("BB");
    expect(initials("Kunde AG")).toBe("K");
    expect(initials("Ärzte-Haus")).toBe("ÄH");
    expect(initials("GmbH")).toBe("G");
    expect(initials("–")).toBe("");
  });
});
