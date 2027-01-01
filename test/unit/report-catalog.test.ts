/** Startseite der Auswertungen: jede Karte führt auf eine echte Seite, seltene Menüeinträge bleiben erreichbar, die Suche kennt die üblichen Namen. */
import { describe, expect, it } from "vitest";
import { REPORT_CATALOG, searchCatalog } from "@/components/accounting/report/catalog";
import { neighbourPeriod, percentText, reportFileHref, sendHref, sheetHref, signedText } from "@/components/accounting/report/result-ui";
import { defaultResultPeriod, inPeriod, periodMonths, resultPeriodLabel } from "@/domain/accounting/report/bwa/period";
import { PAGE_ACCESS } from "@/lib/auth/access-routes";
import { NAV_GROUPS } from "@/lib/nav";

const CARDS = REPORT_CATALOG.flatMap((g) => g.cards);

describe("Katalog der Auswertungen", () => {
  it("drei Gruppen, eindeutige Karten, jede Adresse ist eine Seite mit Einstufung", () => {
    expect(REPORT_CATALOG.map((g) => g.title)).toEqual(["Wie läuft das Geschäft?", "Für das Finanzamt", "Für die Steuerberatung"]);
    expect(new Set(CARDS.map((c) => c.key)).size).toBe(CARDS.length);
    expect(new Set(CARDS.map((c) => c.href)).size).toBe(CARDS.length);
    for (const c of CARDS) expect(Object.keys(PAGE_ACCESS), c.href).toContain(c.href);
  });
  it("was nicht in der Seitenleiste steht, hat hier eine Karte", () => {
    const hidden = NAV_GROUPS.flatMap((g) => g.items).filter((i) => i.hidden);
    expect(hidden.length).toBeGreaterThan(0);
    for (const i of hidden) expect(CARDS.map((c) => c.href), i.label).toContain(i.href);
  });
  it("findet die Namen anderer Programme", () => {
    const keys = (q: string): string[] => searchCatalog(q).flatMap((g) => g.cards.map((c) => c.key));
    expect(keys("BWA")).toEqual(["bwa"]);
    expect(keys("GuV")).toEqual(["guv"]);
    expect(keys("EÜR")).toEqual(["euer"]);
    expect(keys("euer")).toContain("euer");
    expect(keys("OP-Liste")).toEqual(["offene-posten"]);
    expect(keys("Kontenblatt")).toEqual(["kontenblatt"]);
    expect(keys("Buchungsübersicht")).toEqual(["umsaetze", "journal"]);
    expect(keys("SuSa")).toEqual(["salden"]);
    expect(keys("aussenstaende")).toEqual(["offene-posten"]);
    expect(keys("gibtesnicht")).toEqual([]);
    expect(keys("  ")).toHaveLength(CARDS.length);
  });
});

describe("Zeitraum und Adressen", () => {
  it("Monate, Namen und Satzanfang", () => {
    expect(periodMonths("Q3")).toEqual({ from: 7, to: 9 });
    expect(periodMonths("YEAR")).toEqual({ from: 1, to: 12 });
    expect(periodMonths("05")).toEqual({ from: 5, to: 5 });
    expect(resultPeriodLabel("Q4", 2026)).toBe("4. Quartal 2026");
    expect(inPeriod("03", 2026)).toBe("Im März 2026");
  });
  it("Vorgabe ist der letzte abgeschlossene Monat, im Januar der Dezember davor", () => {
    expect(defaultResultPeriod([2025, 2026], { year: 2026, month: 8 })).toEqual({ year: 2026, period: "07" });
    expect(defaultResultPeriod([2026, 2027], { year: 2027, month: 1 })).toEqual({ year: 2026, period: "12" });
    expect(defaultResultPeriod([2027], { year: 2027, month: 1 })).toEqual({ year: 2027, period: "01" });
    expect(defaultResultPeriod([2025], { year: 2027, month: 1 })).toEqual({ year: 2025, period: "YEAR" });
    expect(defaultResultPeriod([2025, 2026], { year: 2026, month: 8 }, 2025)).toEqual({ year: 2025, period: "YEAR" });
  });
  it("Blättern geht über den Jahreswechsel, aber nur in angelegte Jahre", () => {
    expect(neighbourPeriod(2026, "12", 1, [2026, 2027])).toEqual({ year: 2027, period: "01" });
    expect(neighbourPeriod(2026, "Q1", -1, [2025, 2026])).toEqual({ year: 2025, period: "Q4" });
    expect(neighbourPeriod(2026, "YEAR", 1, [2026])).toBeNull();
    expect(neighbourPeriod(2026, "05", -1, [2026])).toEqual({ year: 2026, period: "04" });
  });
  it("Adressen und Texte", () => {
    expect(reportFileHref("bwa", "pdf", { year: 2026, period: "12", formYear: undefined })).toBe("/buchhaltung/auswertungen/datei/bwa?format=pdf&year=2026&period=12");
    expect(sheetHref(1200, 2026)).toBe("/buchhaltung/auswertungen/kontenblatt?account=1200&year=2026");
    expect(sendHref("bwa", 2026, "Q1")).toBe("/buchhaltung/auswertungen/senden?bericht=bwa&year=2026&period=Q1");
    expect(percentText(-123)).toBe("-12,3 %");
    expect(percentText(null)).toBe("");
    expect(signedText(150)).toMatch(/^\+1,50/);
    expect(signedText(-150)).toMatch(/^-1,50/);
  });
});
