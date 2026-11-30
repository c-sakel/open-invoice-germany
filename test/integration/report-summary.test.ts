/**
 * Kurzauswertung aus dem EÜR-Kern: Summe = EÜR-Überschuss (je Cent), Zeilen je Kategorie und Monat, Zeilen ohne Kategorie je
 * Formularzeile, Vorjahresspalte, Gegenbuchung mindert, Entnahmen/Einlagen und Klärposten zählen nicht, Kopf (keine BWA,
 * PARTIAL), Fehlerfälle, Firmentrennung. Testjahr 2487 (Folgejahr 2488 nur mit Journal, Bank, Kasse: keine Belegnummern).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { AccountingError } from "@/domain/accounting/errors";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { getSummary, SUMMARY_NOTE, type SummaryReport, type SummaryRow } from "@/domain/accounting/report/summary";
import { REPORT_DISCLAIMER, REPORT_PARTIAL_WARNING } from "@/domain/accounting/report/common";
import { dbInternal } from "@/lib/db";
import { setupAccountingOrg } from "../helpers/accounting";
import { bankCategory, bankUndo, cashBookOf, cashEntry, invoiceBooked, invoicePaid, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";

const Y = 2487;
const NEXT = 2488;
const NOW = new Date("2489-03-01T10:00:00.000Z");

const code = async (p: () => Promise<unknown>): Promise<string> => {
  try {
    await p();
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
};

const summary = (orgId: string, year: number, extra: { formYear?: number } = {}) => getSummary(orgId, { year, formYear: 2026, ...extra, now: NOW });
const rowOf = (s: SummaryReport, rowKey: string): SummaryRow => {
  const r = s.rows.find((x) => x.rowKey === rowKey);
  if (!r) throw new Error(`Zeile ${rowKey} fehlt: ${s.rows.map((x) => x.rowKey).join(",")}`);
  return r;
};

describe("Kurzauswertung: Goldtest mit Vorjahr", () => {
  let o: ReportTestOrg;

  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Kurzauswertung Gold" });
    // 2487: Rechnung 1.000 € + 19 % im März bezahlt; Bank: Erlös 19 % (brutto 595 €) im Mai, Miete 595 € im Juli, Gebühren 12,50 € im Mai,
    // Büro per Kasse im August; Bankgebühr im Oktober wird per Storno zurückgenommen (Gegenbuchung mindert die Zeile).
    const a = await invoiceBooked(o, `${Y}-03-10`, 100_000, 19);
    await invoicePaid(o, a.id, a.grossCents, `${Y}-03-20`);
    await bankCategory(o, `${Y}-05-04`, "CRDT", 59_500, "EINNAHME_19");
    await bankCategory(o, `${Y}-05-31`, "DBIT", 1_250, "BANKGEBUEHREN");
    await bankCategory(o, `${Y}-07-01`, "DBIT", 59_500, "MIETE");
    const book = await cashBookOf(o);
    await cashEntry(o, book, `${Y}-08-01`, "IN", 30_000, "PRIVATEINLAGE");
    await cashEntry(o, book, `${Y}-08-05`, "OUT", 5_950, "BUEROBEDARF");
    const wrong = await bankCategory(o, `${Y}-10-10`, "DBIT", 2_000, "BANKGEBUEHREN");
    await bankUndo(o, wrong);
    // 2488: nur Bank und Kasse (kein Belegnummernkreis).
    await bankCategory(o, `${NEXT}-02-02`, "CRDT", 119_000, "EINNAHME_19");
    await bankCategory(o, `${NEXT}-02-20`, "DBIT", 11_900, "BUEROBEDARF");
    await bankCategory(o, `${NEXT}-11-20`, "DBIT", 1_250, "BANKGEBUEHREN");
  }, 180_000);

  it("Summe der Kurzauswertung ist der Überschuss der EÜR (je Cent), Kopf ohne BWA", async () => {
    const s = await summary(o.orgId, Y);
    const euer = await getEuerReport(o.orgId, { year: Y, formYear: 2026, now: NOW });
    expect(euer.totals.surplusCents).not.toBeNull();
    expect(s.totals.resultCents).toBe(euer.totals.surplusCents);
    expect(s.totals.incomeCents).toBe(euer.totals.incomeCents);
    expect(s.totals.expensesCents).toBe(euer.totals.expensesCents);
    expect(s.totals.resultCents).toBe(s.totals.incomeCents - s.totals.expensesCents);
    expect(s.header.disclaimer).toBe(REPORT_DISCLAIMER);
    expect(s.header.partialWarning).toBeNull();
    expect(s.header.note).toBe(SUMMARY_NOTE);
    expect(SUMMARY_NOTE).toContain("keine BWA");
    expect(s.header.complete).toBe(true);
    expect(s.formYear).toBe(2026);
  });

  it("gliedert je Kategorie und Monat; Gegenbuchung mindert; Kategorien ohne Wirkung fehlen; Monatssummen stimmen", async () => {
    const s = await summary(o.orgId, Y);
    const miete = rowOf(s, "EXPENSE:MIETE");
    expect(miete.label).not.toBeNull();
    expect(miete.monthsCents[6]).toBeGreaterThan(0);
    expect(miete.monthsCents.filter((v) => v !== 0)).toHaveLength(1);
    const fees = rowOf(s, "EXPENSE:BANKGEBUEHREN");
    expect(fees.monthsCents[4]).toBe(1_250);
    expect(fees.monthsCents[9]).toBe(0); // Oktober: Buchung und Storno heben sich auf
    expect(fees.totalCents).toBe(1_250);
    expect(s.rows.some((r) => r.categoryKey === "PRIVATEINLAGE")).toBe(false);
    const erloes = rowOf(s, "INCOME:EINNAHME_19");
    expect(erloes.direction).toBe("INCOME");
    expect(erloes.monthsCents[4]).toBeGreaterThan(0);
    // Σ Zeilen je Monat = Monatssumme, Ergebnis je Monat = Einnahmen − Ausgaben.
    for (let m = 0; m < 12; m += 1) {
      const inc = s.rows.filter((r) => r.direction === "INCOME").reduce((t, r) => t + r.monthsCents[m], 0);
      const exp = s.rows.filter((r) => r.direction === "EXPENSE").reduce((t, r) => t + r.monthsCents[m], 0);
      expect(s.monthly.incomeCents[m]).toBe(inc);
      expect(s.monthly.expensesCents[m]).toBe(exp);
      expect(s.monthly.resultCents[m]).toBe(inc - exp);
    }
    for (const r of s.rows) expect(r.monthsCents.reduce((t, v) => t + v, 0), r.rowKey).toBe(r.totalCents);
    // Rechnungszahlung ohne Kategorie steht je Formularzeile (Z15), nicht in einer Sammelzeile.
    const noCat = s.rows.filter((r) => r.categoryKey === null);
    expect(noCat.length).toBeGreaterThan(0);
    for (const r of noCat) expect(r.line !== null || r.euerKey !== null, r.rowKey).toBe(true);
    expect(noCat.some((r) => r.line === 15 && r.monthsCents[2] === 100_000)).toBe(true);
    expect(s.previous).toBeNull(); // 2486 hat kein Geschäftsjahr
  });

  it("Vorjahresspalte: Summen und Zeilen des Vorjahres, Ergebnis des Vorjahres = EÜR des Vorjahres", async () => {
    const s = await summary(o.orgId, NEXT);
    const prevEuer = await getEuerReport(o.orgId, { year: Y, formYear: 2026, now: NOW });
    expect(s.previous).toEqual({
      year: Y,
      incomeCents: prevEuer.totals.incomeCents,
      expensesCents: prevEuer.totals.expensesCents,
      resultCents: prevEuer.totals.surplusCents,
      complete: true,
    });
    const euer = await getEuerReport(o.orgId, { year: NEXT, formYear: 2026, now: NOW });
    expect(s.totals.resultCents).toBe(euer.totals.surplusCents);
    const fees = rowOf(s, "EXPENSE:BANKGEBUEHREN");
    expect(fees.totalCents).toBe(1_250);
    expect(fees.monthsCents[10]).toBe(1_250);
    expect(fees.previousTotalCents).toBe(1_250);
    expect(rowOf(s, "EXPENSE:MIETE").totalCents).toBe(0);
    expect(rowOf(s, "EXPENSE:MIETE").previousTotalCents).toBeGreaterThan(0);
    expect(rowOf(s, "INCOME:EINNAHME_19").monthsCents[1]).toBeGreaterThan(0);
  });

  it("Fehler: Formularjahr fehlt, unbekanntes Geschäftsjahr, ungültige Eingabe, fremde Firma ohne Buchhaltung", async () => {
    expect(await code(() => getSummary(o.orgId, { year: Y, formYear: 2999, now: NOW }))).toBe("FORM_YEAR_MISSING");
    expect(await code(() => summary(o.orgId, 2400))).toBe("FISCAL_YEAR_MISSING");
    expect(await code(() => summary(o.orgId, 1999))).toBe("VALIDATION");
    expect(await code(() => getSummary(o.orgId, { year: Y, now: new Date("x") }))).toBe("VALIDATION");
    const plain = await setupAccountingOrg({ year: Y, name: "Kurzauswertung ausgeschaltet" });
    expect(await code(() => summary(plain.orgId, Y))).toBe("NOT_ENABLED");
  });

  it("Firmen sind getrennt, PARTIAL-Jahr trägt den Warnkopf", async () => {
    const other = await mkReportOrg({ year: Y, now: NOW, name: "Kurzauswertung Fremd" });
    const s = await summary(other.orgId, Y);
    expect(s.rows).toEqual([]);
    expect(s.totals).toEqual({ incomeCents: 0, expensesCents: 0, resultCents: 0 });
    await dbInternal.fiscalYear.update({ where: { orgId_year: { orgId: other.orgId, year: Y } }, data: { completeness: "PARTIAL" }, select: { id: true } });
    const p = await summary(other.orgId, Y);
    expect(p.header.partial).toBe(true);
    expect(p.header.partialWarning).toBe(REPORT_PARTIAL_WARNING);
  });
});
