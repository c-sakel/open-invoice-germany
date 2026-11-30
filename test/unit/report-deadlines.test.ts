/** Fristen der Meldungen: Berliner Kalendertag, Werktagsverschiebung, Dauerfrist, Zeitraumgrenzen. */
import { describe, expect, it } from "vitest";
import { LANDESFEIERTAGE_HINWEIS, periodMonths, periodRange, specialPrepaymentDue, vatReturnDue, zmDue } from "@/domain/accounting/report/deadlines";
import { berlinMidnight } from "@/lib/berlin-time";

const iso = (d: Date) => d.toISOString().slice(0, 10);

describe("USt-Voranmeldung", () => {
  it("10.01.2026 ist ein Samstag: Fälligkeit Montag 12.01.", () => {
    expect(iso(vatReturnDue(2025, "12", false))).toBe("2026-01-12");
  });
  it("Monat ohne Verschiebung: Januar 2026 -> 10.02.2026 (Dienstag)", () => {
    expect(iso(vatReturnDue(2026, "01", false))).toBe("2026-02-10");
  });
  it("Dauerfrist Dezember -> 10.02. des Folgejahres", () => {
    expect(iso(vatReturnDue(2025, "12", true))).toBe("2026-02-10");
  });
  it("Quartal IV -> 10.01. des Folgejahres (2027: Sonntag -> Montag 11.01.)", () => {
    expect(iso(vatReturnDue(2026, "Q4", false))).toBe("2027-01-11");
    expect(iso(vatReturnDue(2024, "Q4", false))).toBe("2025-01-10");
  });
  it("Quartal mit Dauerfrist: Q1 -> 10.05.", () => {
    expect(iso(vatReturnDue(2025, "Q1", true))).toBe("2025-05-12");
  });
  it("Fälligkeit auf Feiertag: 10.04. nach Karfreitag/Ostern wird verschoben (Ostermontag 10.04.2023)", () => {
    expect(iso(vatReturnDue(2023, "03", false))).toBe("2023-04-11");
  });
});

describe("Sondervorauszahlung", () => {
  it("10.02. des Jahres", () => {
    expect(iso(specialPrepaymentDue(2026))).toBe("2026-02-10");
  });
  it("10.02.2029 ist ein Samstag -> Montag 12.02.", () => {
    expect(iso(specialPrepaymentDue(2029))).toBe("2029-02-12");
  });
});

describe("Zusammenfassende Meldung", () => {
  it("März -> 25.04. (2011: Ostermontag -> Dienstag 26.04.)", () => {
    expect(iso(zmDue(2011, "03"))).toBe("2011-04-26");
  });
  it("März 2026 -> 25.04. ist Samstag -> Montag 27.04.", () => {
    expect(iso(zmDue(2026, "03"))).toBe("2026-04-27");
  });
  it("Quartal IV -> 25.01. des Folgejahres", () => {
    expect(iso(zmDue(2025, "Q4"))).toBe("2026-01-26");
  });
  it("Dezember -> 25.01.", () => {
    expect(iso(zmDue(2024, "12"))).toBe("2025-01-27");
  });
});

describe("Zeitraumgrenzen und -schlüssel", () => {
  it("Quartal II = 01.04. bis 01.07. (Berliner Mitternacht, Sommerzeit)", () => {
    const r = periodRange(2026, "Q2");
    expect(r.from.getTime()).toBe(berlinMidnight(2026, 4, 1).getTime());
    expect(r.to.getTime()).toBe(berlinMidnight(2026, 7, 1).getTime());
    expect(r.from.toISOString()).toBe("2026-03-31T22:00:00.000Z");
  });
  it("Dezember endet am 01.01. des Folgejahres, Berliner Winterzeit", () => {
    const r = periodRange(2026, "12");
    expect(r.to.toISOString()).toBe("2026-12-31T23:00:00.000Z");
  });
  it("Monate je Schlüssel", () => {
    expect(periodMonths("07")).toEqual({ firstMonth: 7, lastMonth: 7 });
    expect(periodMonths("Q3")).toEqual({ firstMonth: 7, lastMonth: 9 });
  });
  it("ungültiger Schlüssel wirft", () => {
    for (const bad of ["13", "00", "Q5", "1", "q1", ""]) expect(() => periodMonths(bad)).toThrow();
  });
  it("Hinweis zu Landesfeiertagen vorhanden", () => {
    expect(LANDESFEIERTAGE_HINWEIS).toMatch(/Landesfeiertage/);
  });
});
