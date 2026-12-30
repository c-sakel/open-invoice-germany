/**
 * Summen- und Saldenliste und Journal-Export: Soll = Haben, Vortrag nur bei Bestandskonten, Buchungssätze ergeben je Konto
 * dieselben Summen wie das Journal, ZIP vollständig, Firmentrennung, Fehlerfälle. Testjahr 2491 (Folgejahr 2492 ohne Belege).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccountingError } from "@/domain/accounting/errors";
import { getAccountBalances } from "@/domain/accounting/report/balances";
import { buildJournalExport, toPostingPairs, type ExportLine } from "@/domain/accounting/report/journal-export";
import { dbInternal } from "@/lib/db";
import { unzipBuffer } from "../helpers/datev-fixtures";
import { bankCategory, bankUndo, invoiceBooked, invoicePaid, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";

const Y = 2491;
const NEXT = 2492;
const NOW = new Date("2493-03-01T10:00:00.000Z");
// Zeitstempel im ZIP reichen nur bis 2107.
const EXPORTED_AT = new Date("2026-06-01T10:00:00.000Z");

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
};

const line = (lineNo: number, accountNumber: number, side: "D" | "C", amountCents: number, taxCode: string | null = null, vatKz: string | null = null): ExportLine => ({
  lineNo, accountNumber, side, amountCents, taxCode, vatKz, vatBaseCents: null, categoryKey: null, euerKey: null, text: null,
});

describe("toPostingPairs", () => {
  it("Eingangsrechnung: Aufwand und Vorsteuer je an das Gegenkonto", () => {
    expect(toPostingPairs([line(1, 4930, "D", 10000, "VST19"), line(2, 1576, "D", 1900, "VST19", "66"), line(3, 1600, "C", 11900)]).map((p) => [p.debitAccount, p.creditAccount, p.amountCents, p.vatKz])).toEqual([
      [4930, 1600, 10000, null],
      [1576, 1600, 1900, "66"],
    ]);
  });

  it("§ 13b: Vorsteuer an Umsatzsteuer, Aufwand voll an das Gegenkonto", () => {
    const r = toPostingPairs([line(1, 4964, "D", 10000, "RC13B_EU"), line(2, 1787, "C", 1900, "RC13B_EU", "46"), line(3, 1577, "D", 1900, "RC13B_EU", "67"), line(4, 1600, "C", 10000)]);
    expect(r.map((p) => [p.debitAccount, p.creditAccount, p.amountCents, p.vatKz])).toEqual([
      [1577, 1787, 1900, "67/46"],
      [4964, 1600, 10000, null],
    ]);
  });

  it("nicht ausgeglichene Zeilen werfen", () => {
    expect(() => toPostingPairs([line(1, 1, "D", 2), line(2, 2, "C", 1)])).toThrow(AccountingError);
  });
});

describe("Summen und Salden, Journal-Export", () => {
  let o: ReportTestOrg;
  let other: ReportTestOrg;
  let invoiceNumber: string;

  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Journal Export" });
    other = await mkReportOrg({ year: Y, now: NOW, name: "Journal Export Fremd" });
    const a = await invoiceBooked(o, `${Y}-03-10`, 100_000, 19);
    await invoicePaid(o, a.id, a.grossCents, `${Y}-03-20`);
    invoiceNumber = (await dbInternal.invoice.findUniqueOrThrow({ where: { id: a.id }, select: { number: true } })).number ?? "";
    await bankCategory(o, `${Y}-07-01`, "DBIT", 59_500, "MIETE");
    const wrong = await bankCategory(o, `${Y}-10-10`, "DBIT", 2_000, "BANKGEBUEHREN");
    await bankUndo(o, wrong);
    await bankCategory(o, `${NEXT}-02-20`, "DBIT", 1_250, "BANKGEBUEHREN");
  }, 180_000);

  afterAll(async () => {
    await dbInternal.$disconnect();
  });

  it("Soll = Haben; Salden stimmen; Vortrag nur bei Bestandskonten", async () => {
    const r = await getAccountBalances(o.orgId, Y);
    expect(r.totals.debitCents).toBe(r.totals.creditCents);
    expect(r.totals.debitCents).toBeGreaterThan(0);
    expect(r.rows.every((x) => x.openingCents === 0 && x.balanceCents === x.debitCents - x.creditCents)).toBe(true);
    const bank = r.rows.filter((x) => x.kind === "MONEY").reduce((s, x) => s + x.balanceCents, 0);
    expect(bank).toBe(119_000 - 59_500);
    expect(r.rows.filter((x) => x.kind === "REVENUE").reduce((s, x) => s + x.balanceCents, 0)).toBe(-100_000);

    const next = await getAccountBalances(o.orgId, NEXT);
    expect(next.rows.filter((x) => x.kind === "MONEY").reduce((s, x) => s + x.openingCents, 0)).toBe(bank);
    expect(next.rows.filter((x) => x.kind === "REVENUE" || x.kind === "EXPENSE").every((x) => x.openingCents === 0)).toBe(true);
    expect(next.totals.debitCents).toBe(1_250);
  });

  it("ZIP: alle Dateien, Buchungssätze ergeben je Konto die Summen der Saldenliste", async () => {
    const file = await buildJournalExport(o.orgId, Y, EXPORTED_AT);
    expect(file.filename).toBe(`journal-export-${Y}.zip`);
    const zip = unzipBuffer(file.bytes);
    try {
      expect([...zip.names].sort()).toEqual(["LIESMICH.txt", "buchungssaetze.csv", "journalzeilen.csv", "kontenplan.csv", "summen-und-salden.csv"]);
      const rows = zip.read("buchungssaetze.csv").toString("utf8").replace(/^\uFEFF/, "").trim().split("\r\n").slice(1).map((l) => l.split(";"));
      const cents = (s: string): number => Number(s.replace(",", ""));
      const debit = new Map<number, number>();
      const credit = new Map<number, number>();
      for (const c of rows) {
        debit.set(Number(c[4]), (debit.get(Number(c[4])) ?? 0) + cents(c[6]));
        credit.set(Number(c[5]), (credit.get(Number(c[5])) ?? 0) + cents(c[6]));
      }
      for (const b of (await getAccountBalances(o.orgId, Y)).rows) {
        expect(debit.get(b.accountNumber) ?? 0, `Soll ${b.accountNumber}`).toBe(b.debitCents);
        expect(credit.get(b.accountNumber) ?? 0, `Haben ${b.accountNumber}`).toBe(b.creditCents);
      }
      // Belegnummer an Rechnung und Zahlung, Storno mit Verweis, Hinweis auf die Automatik.
      expect(rows.filter((c) => c[3] === invoiceNumber).length).toBeGreaterThanOrEqual(3);
      expect(rows.some((c) => /^\d+\/2491$/.test(c[10]))).toBe(true);
      expect(zip.read("LIESMICH.txt").toString("utf8")).toContain("Automatik");
    } finally {
      zip.cleanup();
    }
  });

  it("fremde Firma ohne Buchungen: leer; Jahr ohne Geschäftsjahr: FISCAL_YEAR_MISSING", async () => {
    expect((await getAccountBalances(other.orgId, Y)).rows).toEqual([]);
    expect((await buildJournalExport(other.orgId, Y, EXPORTED_AT)).entryCount).toBe(0);
    expect(await code(buildJournalExport(o.orgId, 2470, EXPORTED_AT))).toBe("FISCAL_YEAR_MISSING");
  });
});
