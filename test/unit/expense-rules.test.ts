import { describe, expect, it } from "vitest";
import { detectInterval } from "@/domain/expense/detect";
import { dueDays, matchCandidates, nearestDue, nextDueDay, withinTolerance, type MatchExpense } from "@/domain/expense/schedule";
import { addIsoDays, addIsoMonths, anchorDayOf, formatIsoDayDe, isIsoDay, isoDaysBetween } from "@/lib/iso-day";

const monthly = (firstDue: string) => ({ interval: "MONTHLY" as const, anchorDay: anchorDayOf(firstDue), firstDue });

describe("Kalendertage", () => {
  it("rechnet ueber Monatsenden, Schaltjahre und Zeitumstellung", () => {
    expect(addIsoDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addIsoDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(isoDaysBetween("2026-10-24", "2026-10-26")).toBe(2);
    expect(addIsoMonths("2026-01-31", 1, 31)).toBe("2026-02-28");
    expect([isIsoDay("2026-02-29"), isIsoDay("2028-02-29"), isIsoDay("2026-2-1"), isIsoDay("")]).toEqual([false, true, false, false]);
    expect(formatIsoDayDe("2026-03-09")).toBe("09.03.2026");
  });
});

describe("Termine", () => {
  it("Monatsletzter bleibt Monatsletzter, der 30. springt nach dem Februar zurueck", () => {
    expect(dueDays(monthly("2026-01-31"), "2026-05-01")).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
    expect(dueDays(monthly("2026-01-30"), "2026-04-01")).toEqual(["2026-01-30", "2026-02-28", "2026-03-30"]);
  });
  it("vierteljaehrlich, jaehrlich und der naechste Termin ab heute", () => {
    expect(dueDays({ interval: "QUARTERLY", anchorDay: 15, firstDue: "2026-01-15" }, "2026-12-31")).toEqual(["2026-01-15", "2026-04-15", "2026-07-15", "2026-10-15"]);
    expect(nextDueDay({ interval: "YEARLY", anchorDay: 1, firstDue: "2024-07-01" }, "2026-07-02")).toBe("2027-07-01");
    expect(nextDueDay(monthly("2026-03-05"), "2026-03-05")).toBe("2026-03-05");
  });
  it("naechstgelegener Termin nur im Zeitfenster", () => {
    const dues = ["2026-01-15", "2026-04-15"];
    const t = { interval: "QUARTERLY" as const, anchorDay: 15, firstDue: "2026-01-15" };
    expect(nearestDue(t, dues, "2026-01-02")).toBe("2026-01-15");
    expect(nearestDue(t, dues, "2026-03-01")).toBeNull();
  });
});

describe("Zuordnung", () => {
  const dues = ["2026-01-05", "2026-02-05", "2026-03-05"];
  const expense = (over: Partial<MatchExpense> = {}): MatchExpense => ({ ...monthly("2026-01-05"), id: "e", amountCents: 10000, toleranceBp: 1500, dues, open: new Set(dues), ...over });
  const mine = new Set(["e"]);

  it("Toleranz ganzzahlig an der Grenze", () => {
    expect([withinTolerance(10000, 11500, 1500), withinTolerance(10000, 11501, 1500), withinTolerance(10000, 8500, 1500), withinTolerance(10000, 8499, 1500)]).toEqual([true, false, true, false]);
  });
  it("je Termin der passendste, je Kandidat ein Termin", () => {
    const out = matchCandidates([expense()], [
      { id: "a", day: "2026-01-06", cents: 10900, expenseIds: mine },
      { id: "b", day: "2026-01-08", cents: 10000, expenseIds: mine },
      { id: "c", day: "2026-02-01", cents: 10000, expenseIds: mine },
      { id: "fremd", day: "2026-03-05", cents: 10000, expenseIds: new Set(["x"]) },
      { id: "teuer", day: "2026-03-05", cents: 20000, expenseIds: mine },
    ]);
    expect([...out]).toEqual(expect.arrayContaining([["e|2026-01-05", "b"], ["e|2026-02-05", "c"]]));
    expect(out.size).toBe(2);
  });
  it("rutscht nicht zum Nachbartermin, wenn der eigene schon versorgt ist", () => {
    expect(matchCandidates([expense({ open: new Set(["2026-02-05"]) })], [{ id: "a", day: "2026-01-07", cents: 10000, expenseIds: mine }]).size).toBe(0);
  });
});

describe("Erkennung", () => {
  const row = (day: string, cents: number) => ({ id: day, day, cents });
  it("monatlich ab drei aehnlichen, vierteljaehrlich, jaehrlich ab zwei", () => {
    expect(detectInterval([row("2026-01-10", 4900), row("2026-02-10", 4900), row("2026-03-11", 5200)], "2026-03-20")).toMatchObject({ interval: "MONTHLY", count: 3, last: { cents: 5200 } });
    expect(detectInterval([row("2026-01-10", 4900), row("2026-02-10", 4900)], "2026-02-20")).toBeNull();
    expect(detectInterval([row("2025-07-01", 9000), row("2025-10-01", 9000), row("2026-01-02", 9000)], "2026-01-20")?.interval).toBe("QUARTERLY");
    expect(detectInterval([row("2025-02-01", 60000), row("2026-02-03", 63000)], "2026-02-20")?.interval).toBe("YEARLY");
  });
  it("wechselnde Betraege, haeufige Einkaeufe und Vergangenes nicht", () => {
    expect(detectInterval([row("2026-01-10", 1000), row("2026-02-10", 9000), row("2026-03-10", 4000)], "2026-03-20")).toBeNull();
    expect(detectInterval(["2026-03-02", "2026-03-09", "2026-03-16", "2026-03-23"].map((d) => row(d, 1000)), "2026-03-24")).toBeNull();
    expect(detectInterval([row("2025-01-10", 4900), row("2025-02-10", 4900), row("2025-03-10", 4900)], "2026-03-20")).toBeNull();
  });
});
