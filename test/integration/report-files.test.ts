/**
 * Auswertungen als PDF und CSV: jede Art läuft, Zahlen wie im Bericht, Dateinamen, Briefpapier-Angaben, lange Listen über
 * mehrere Seiten, offene Posten ohne Buchhaltung, Fehlerfälle. Testjahr 2747. Kein Netz.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { buildReportFile, type ReportFileRequest } from "@/domain/accounting/report/files/build";
import { REPORT_FILE_KINDS } from "@/domain/accounting/report/files/kinds";
import { bankCategory, bulkJournal, incomingOpen, invoiceBooked, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { parsePdf, testPdfTheme } from "../helpers/pdf-theme";

const Y = 2747;
const now = new Date(`${Y + 1}-01-10T10:00:00.000Z`);
const OUT = process.env.REPORT_PDF_OUT;
const clean = (s: string): string => s.replace(/\s+/g, " ");

describe("Auswertungen als Datei", () => {
  let o: ReportTestOrg;
  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, nextYear: true, now, name: "Tischlerei Muster" });
    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { zmPeriod: "QUARTER", vatPeriod: "QUARTER" } });
    await invoiceBooked(o, `${Y}-12-03`, 100_000, 19);
    await bankCategory(o, `${Y}-12-05`, "DBIT", 59_500, "MIETE");
    await incomingOpen(o, `${Y}-12-20`, [{ categoryKey: "BUEROBEDARF", netCents: 20_000, taxCode: "VST19" }] as never);
  }, 120_000);

  const file = (r: Partial<ReportFileRequest> & Pick<ReportFileRequest, "kind" | "format">) => buildReportFile(o.orgId, { year: Y, ...(r.kind === "euer" || r.kind === "umsatzsteuer" ? { formYear: 2026 } : {}), ...r }, { now, theme: testPdfTheme() });
  const text = async (r: Partial<ReportFileRequest> & Pick<ReportFileRequest, "kind">): Promise<string> => {
    const f = await file({ ...r, format: "pdf" });
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(`${OUT}/${f.filename}`, f.content);
    }
    expect(f.content.subarray(0, 5).toString()).toBe("%PDF-");
    return clean((await parsePdf(f.content)).text);
  };

  it("BWA: Sätze, Beträge, Firma in der Fußzeile", async () => {
    const t = await text({ kind: "bwa", period: "12" });
    expect(t).toContain("BWA");
    expect(t).toContain(`Dezember ${Y}`);
    expect(t).toContain("blieben dir nach allen gebuchten Kosten 300,00 €");
    expect(t).toContain("Umsatzerlöse");
    expect(t).toContain("1.000,00");
    expect(t).toContain("Vorläufiges Ergebnis");
    expect(t).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei");
    expect(t).not.toContain("Personalkosten"); // leere Zeilen fehlen
    expect(t).toContain("Tischlerei Muster");
  });

  it("GuV: Posten nach § 275, als Entwurf gekennzeichnet", async () => {
    const t = await text({ kind: "guv", period: "YEAR" });
    expect(t).toContain("Entwurf für die Kanzlei, kein Jahresabschluss");
    expect(t).toContain("Gesamtkostenverfahren nach § 275 Abs. 2 HGB");
    expect(t).toContain("Sonstige betriebliche Aufwendungen");
    expect(t).toContain("-700,00");
    expect(t).toContain("Jahresüberschuss/Jahresfehlbetrag");
  });

  it("EÜR, Umsatzsteuer, ZM, Salden, offene Posten, Kontenblatt", async () => {
    expect(await text({ kind: "euer" })).toContain("Summe abziehbare Betriebsausgaben");
    const vat = await text({ kind: "umsatzsteuer", period: "Q4" });
    expect(vat).toContain("Zu zahlen: 57,00 €"); // 190,00 − 95,00 − 38,00
    expect(vat).toContain("1.000");
    expect(await text({ kind: "zm", period: "Q4" })).toContain("Nichts zu melden in diesem Zeitraum");
    const s = await text({ kind: "salden" });
    expect(s).toContain("1400");
    expect(s).toContain("1.190,00 S");
    const op = await text({ kind: "offene-posten" });
    expect(op).toContain("Kunden schulden dir");
    expect(op).toContain("1.190,00 €");
    expect(op).toContain("238,00 €");
    const k = await text({ kind: "kontenblatt", account: 1400 });
    expect(k).toContain("Kontenblatt 1400");
    expect(k).toContain("Endstand");
  });

  it("CSV aller Arten: BOM, Semikolon, Dateiname ohne Nutzertext", async () => {
    for (const kind of REPORT_FILE_KINDS) {
      const f = await file({ kind, format: "csv", period: kind === "zm" || kind === "umsatzsteuer" ? "Q4" : "YEAR", account: 1400 });
      const csv = f.content.toString("utf8");
      expect(csv.charCodeAt(0), kind).toBe(0xfeff);
      expect(csv.split("\r\n")[0], kind).toContain(";");
      expect(f.filename, kind).toMatch(/^[a-z0-9-]+\.csv$/i);
    }
    const bwa = (await file({ kind: "bwa", format: "csv", period: "12" })).content.toString("utf8");
    expect(bwa).toContain("Zeile;Umsatzerlöse;;1000,00;100,0;");
    expect(bwa).toContain("Konto;");
  });

  it("lange Listen brechen sauber um: Kopf auf jeder Seite, alle Buchungen da", async () => {
    await bulkJournal(o.orgId, Array.from({ length: 150 }, (_, i) => ({ iso: `${Y}-06-${String((i % 28) + 1).padStart(2, "0")}`, lines: [{ accountNumber: 4930, side: "D" as const, amountCents: 100 + i }, { accountNumber: 1200, side: "C" as const, amountCents: 100 + i }] })));
    const f = await file({ kind: "kontenblatt", account: 4930, format: "pdf" });
    if (OUT) writeFileSync(`${OUT}/lang.pdf`, f.content);
    const pdf = await parsePdf(f.content);
    expect(pdf.numpages).toBeGreaterThan(2);
    expect(pdf.numpages).toBeLessThan(9);
    expect(pdf.text.match(/Gegenkonto/g)?.length).toBe(pdf.numpages);
    expect(pdf.text.match(/Massenbuchung/g)?.length).toBe(150);
  });

  it("offene Posten gehen ohne Buchhaltung, alles andere meldet einen festen Fehler", async () => {
    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { enabled: false } });
    try {
      expect((await file({ kind: "offene-posten", format: "pdf" })).filename).toBe(`offene-posten-${Y + 1}-01-10.pdf`);
      await expect(file({ kind: "bwa", format: "pdf" })).rejects.toThrow(AccountingError);
    } finally {
      await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { enabled: true } });
    }
    await expect(file({ kind: "umsatzsteuer", format: "pdf" })).rejects.toThrow(AccountingError);
    await expect(file({ kind: "kontenblatt", format: "pdf" })).rejects.toThrow(AccountingError);
  });
});
