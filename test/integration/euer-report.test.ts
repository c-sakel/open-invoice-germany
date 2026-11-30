/**
 * EÜR-Bericht aus dem Journal: Goldtest eines Jahres mit Rechnungen, Zahlungen, Eingangsbeleg, Bank, Kasse, AfA und
 * Wertabgabe (Zeilenwerte der Anlage EÜR 2026), Zahlung im Folgejahr, Kopf (Vorerfassung, PARTIAL), Lader (Vorkasse:
 * spätere ausgeglichene Buchung; Vorjahreszahlungen für den kumulierten Stand), Klärposten → complete false,
 * Formularjahr (Schlüsselansicht ohne Tabelle, FORM_YEAR_MISSING nur auf ausdrückliche Anfrage), mehr als 5.000 Buchungen
 * und mehr als 900 Zahlungen einer Gruppe (Id-Blöcke), Schutz. Testjahre 2481–2482.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { AccountingError } from "@/domain/accounting/errors";
import { bookWithdrawal } from "@/domain/accounting/withdrawal";
import { getEuerReport, type EuerReport, type EuerReportLine } from "@/domain/accounting/report/euer/report";
import { euerReadWindow, loadEuerData } from "@/domain/accounting/report/euer/load";
import { dbInternal } from "@/lib/db";
import { REPORT_DISCLAIMER, REPORT_PARTIAL_WARNING } from "@/domain/accounting/report/common";
import { mkPostingOrg } from "../helpers/posting-fixtures";
import {
  bankCategory,
  bankIncomingPayment,
  bookJournal,
  bulkJournal,
  cashBookOf,
  cashEntry,
  depreciation,
  entryOf,
  incomingOpen,
  invoiceBooked,
  invoicePaid,
  mkReportOrg,
  type ReportTestOrg,
} from "../helpers/accounting-report";

const Y = 2481;
const NEXT = 2482;
const FORM = 2026;
const NOW = new Date("2483-03-01T10:00:00.000Z");

const code = async (p: () => Promise<unknown>): Promise<string> => {
  try {
    await p();
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
};

const report = (orgId: string, year: number, extra: { formYear?: number | null } = {}) =>
  getEuerReport(orgId, { year, ...(extra.formYear === null ? {} : { formYear: extra.formYear ?? FORM }), now: NOW });

const lineOf = (r: EuerReport, lineKey: string): EuerReportLine | undefined => r.lines.find((l) => l.lineKey === lineKey);
const amount = (r: EuerReport, lineKey: string): number => lineOf(r, lineKey)?.amountCents ?? 0;
const form = (r: EuerReport, lineKey: string): number => lineOf(r, lineKey)?.formCents ?? 0;

describe("EÜR-Bericht: Goldtest eines Jahres", () => {
  let o: ReportTestOrg;
  let invA: string;
  let invB: string;
  let feeEntry: string;

  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "EÜR Gold GmbH" });
    // Rechnungen: A 1.000 € + 19 % voll bezahlt im März; B 500 € + 7 % (November) bezahlt im Folgejahr; C 200 € + 19 % halb/halb über den Jahreswechsel.
    const a = await invoiceBooked(o, `${Y}-03-10`, 100_000, 19);
    invA = a.id;
    await invoicePaid(o, a.id, a.grossCents, `${Y}-03-20`);
    const b = await invoiceBooked(o, `${Y}-11-15`, 50_000, 7);
    invB = b.id;
    await invoicePaid(o, b.id, b.grossCents, `${NEXT}-01-20`);
    const c = await invoiceBooked(o, `${Y}-06-01`, 20_000, 19);
    await invoicePaid(o, c.id, 11_900, `${Y}-06-10`);
    await invoicePaid(o, c.id, 11_900, `${NEXT}-02-01`);
    // Eingangsbeleg Bürobedarf 100 € + 19 %, offen gebucht, per Bank bezahlt.
    const inc = await incomingOpen(o, `${Y}-04-05`, [{ categoryKey: "BUEROBEDARF", netCents: 10_000, taxCode: "VST19" }]);
    await bankIncomingPayment(o, `${Y}-04-15`, inc.incomingId, inc.grossCents);
    // Bank direkt: Gebühren, Miete (mit Vorsteuer), USt-Zahlung.
    feeEntry = await bankCategory(o, `${Y}-05-31`, "DBIT", 1_250, "BANKGEBUEHREN");
    await bankCategory(o, `${Y}-07-01`, "DBIT", 59_500, "MIETE");
    await bankCategory(o, `${Y}-10-10`, "DBIT", 15_000, "UST_ZAHLUNG");
    // Kasse: Privateinlage und Bürobedarf brutto 59,50 €.
    const book = await cashBookOf(o);
    await cashEntry(o, book, `${Y}-08-01`, "IN", 30_000, "PRIVATEINLAGE");
    await cashEntry(o, book, `${Y}-08-05`, "OUT", 5_950, "BUEROBEDARF");
    // AfA (Sachanlage) und unentgeltliche Wertabgabe Kfz 100 € + 19 %.
    await depreciation(o, `${Y}-12-31`, 80_000);
    await bookWithdrawal(o.orgId, { categoryKey: "WERTABGABE_KFZ_19", date: `${Y}-09-30`, netCents: 10_000, reason: "Private Kfz-Nutzung im Jahr", idempotencyKey: `wd-${randomUUID()}` }, "tester", { now: NOW });
  }, 180_000);

  it("liefert die Zeilenwerte der Anlage EÜR 2026 (Formularwerte, Summen, Überschuss)", async () => {
    const r = await report(o.orgId, Y);
    expect(r.formAvailable).toBe(true);
    expect(r.formYear).toBe(FORM);
    const expected: Record<string, number> = {
      "Z15:ABZ": 110_000,
      "Z17:ABZ": 22_800,
      "Z20:ABZ": 10_000,
      "Z34:ABZ": 80_000,
      "Z40:ABZ": 50_000,
      "Z52:ABZ": 15_000,
      "Z58:ABZ": 12_350,
      "Z59:ABZ": 15_000,
      "Z61:ABZ": 1_250,
      "P:WITHDRAWAL": 11_900,
      "P:DEPOSIT": 30_000,
    };
    const actual = Object.fromEntries(r.lines.map((l) => [l.lineKey, l.formCents]));
    expect(actual).toEqual(expected);
    // Haben-positiv im Rohbetrag: Ausgaben negativ.
    expect(amount(r, "Z34:ABZ")).toBe(-80_000);
    expect(r.totals.incomeCents).toBe(142_800);
    expect(r.totals.expensesCents).toBe(173_600);
    expect(r.totals.notDeductibleCents).toBe(0);
    expect(r.totals.surplusCents).toBe(-30_800);
    expect(r.totals.withdrawalsCents).toBe(11_900);
    expect(r.totals.depositsCents).toBe(30_000);
    expect(r.clarifications).toEqual([]);
    expect(r.complete).toBe(true);
    expect(r.header.complete).toBe(true);
    const l15 = lineOf(r, "Z15:ABZ");
    expect(l15).toMatchObject({ kind: "LINE", line: 15, column: "ABZ", kz: 112, section: "BE", verified: true });
    expect(l15?.text).toContain("Umsatzsteuerpflichtige Betriebseinnahmen");
  });

  it("zeigt den Aufriss bis zur Journalzeile bzw. zum Beleg", async () => {
    const r = await report(o.orgId, Y);
    const z15 = lineOf(r, "Z15:ABZ");
    const fromA = z15?.breakdown.find((b) => b.settled?.originId === invA);
    expect(fromA).toMatchObject({ origin: "PAYMENT", source: "DISTRIBUTED", amountCents: 100_000, yearShifted: false, settled: { origin: "INVOICE", originId: invA } });
    expect(fromA?.settledEntryId).toBe(await entryOf(o.orgId, "INVOICE", invA));
    expect(fromA?.journalNumber).toMatch(/^2481-\d+$/);
    const z61 = lineOf(r, "Z61:ABZ");
    expect(z61?.breakdown).toHaveLength(1);
    expect(z61?.breakdown[0]).toMatchObject({ entryId: feeEntry, source: "DIRECT", amountCents: -1_250, settled: null, bookingDate: `${Y}-05-31`, categoryKey: "BANKGEBUEHREN" });
    expect(z61?.breakdown[0]?.lineIds).toHaveLength(1);
    // Σ Aufriss = Zeilenbetrag je Zeile.
    for (const l of r.lines) expect(l.breakdown.reduce((s, b) => s + b.amountCents, 0), l.lineKey).toBe(l.amountCents);
  });

  it("ordnet die Zahlung einer Vorjahresrechnung dem Folgejahr zu", async () => {
    const r = await report(o.orgId, NEXT);
    expect(form(r, "Z15:ABZ")).toBe(60_000);
    expect(form(r, "Z17:ABZ")).toBe(5_400);
    expect(lineOf(r, "Z15:ABZ")?.breakdown.some((b) => b.settled?.originId === invB && b.amountCents === 50_000)).toBe(true);
    const y = await report(o.orgId, Y);
    expect(lineOf(y, "Z15:ABZ")?.breakdown.some((b) => b.settled?.originId === invB)).toBe(false);
    expect(r.complete).toBe(true);
  });

  it("trägt den festen Kopf, Rundung in Cent und einen reproduzierbaren Werte-Hash", async () => {
    const r = await report(o.orgId, Y);
    expect(r.header).toMatchObject({ disclaimer: REPORT_DISCLAIMER, partialWarning: null, partial: false, formYear: FORM, formAvailable: true, taxation: "SOLL" });
    expect(r.header.rounding).toMatchObject({ mode: "CENT", verified: true });
    expect(r.values["Z15:ABZ"]).toBe(110_000);
    expect(r.values["P:WITHDRAWAL"]).toBe(11_900);
    // Gemeinsame Definition aller Berichte (report/canonical.ts): SHA-256 der Werte mit sortierten Schlüsseln.
    const keys = Object.keys(r.values).sort();
    const canon = JSON.stringify(Object.fromEntries(keys.map((k) => [k, r.values[k]])));
    expect(r.valuesSha256).toBe(createHash("sha256").update(canon, "utf8").digest("hex"));
    const again = await report(o.orgId, Y);
    expect(again.valuesSha256).toBe(r.valuesSha256);
    // Formularjahr ≠ Berichtsjahr: Hinweis.
    expect(r.notices.map((n) => n.code)).toContain("FORM_YEAR_DIFFERS");
  });

  it("zeigt ohne Formulartabelle die Schlüsselansicht, FORM_YEAR_MISSING nur auf ausdrückliche Anfrage", async () => {
    const keyView = await report(o.orgId, Y, { formYear: null });
    expect(keyView.formYear).toBe(Y);
    expect(keyView.formAvailable).toBe(false);
    expect(keyView.header.formAvailable).toBe(false);
    expect(keyView.notices.map((n) => n.code)).toContain("FORM_YEAR_MISSING");
    expect(keyView.lines.find((l) => l.lineKey === "S:BE_UMSATZ_STPFL")).toMatchObject({ kind: "KEY", euerKey: "BE_UMSATZ_STPFL", amountCents: 110_000, formCents: null, line: null });
    expect(keyView.lines.find((l) => l.lineKey === "S:BA_AFA_BEWEGLICH")?.amountCents).toBe(-80_000);
    expect(keyView.totals.surplusCents).toBeNull();
    expect(await code(() => report(o.orgId, Y, { formYear: 2027 }))).toBe("FORM_YEAR_MISSING");
  });
});

describe("EÜR-Bericht: Lader, Klärposten, Kopf, Schutz", () => {
  let o: ReportTestOrg;
  let p2: string;

  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "EÜR Lader GmbH" });
    // Rechnung 119 € (Import), Zahlung 100 € im Mai, Überzahlung 50 € im Folgejahr.
    const s1 = await bookJournal(o, `${Y}-05-02`, [
      { accountNumber: 1400, side: "D", amountCents: 11_900 },
      { accountNumber: 8400, side: "C", amountCents: 10_000, taxCode: "UST19" },
      { accountNumber: 1776, side: "C", amountCents: 1_900, taxCode: "UST19" },
    ]);
    await bookJournal(o, `${Y}-05-20`, [
      { accountNumber: 1200, side: "D", amountCents: 10_000 },
      { accountNumber: 1400, side: "C", amountCents: 10_000, settlesEntryId: s1 },
    ]);
    p2 = await bookJournal(o, `${NEXT}-03-03`, [
      { accountNumber: 1200, side: "D", amountCents: 5_000 },
      { accountNumber: 1400, side: "C", amountCents: 5_000, settlesEntryId: s1 },
    ]);
    // Vorkasse: Rechnung erst am 15.02. des Folgejahres (außerhalb des Lesefensters), Zahlung im November.
    const s2 = await bookJournal(o, `${NEXT}-02-15`, [
      { accountNumber: 1400, side: "D", amountCents: 5_950 },
      { accountNumber: 8400, side: "C", amountCents: 5_000, taxCode: "UST19" },
      { accountNumber: 1776, side: "C", amountCents: 950, taxCode: "UST19" },
    ]);
    await bookJournal(o, `${Y}-11-11`, [
      { accountNumber: 1200, side: "D", amountCents: 5_950 },
      { accountNumber: 1400, side: "C", amountCents: 5_950, settlesEntryId: s2 },
    ]);
  }, 120_000);

  it("lädt die spätere ausgeglichene Buchung einer Vorkasse (Wirkung am Zahlungstag)", async () => {
    const r = await report(o.orgId, Y);
    // Stand(100 €) der Basis 100/19 nach größtem Rest: 84,03 / 15,97; Vorkasse 50 / 9,50.
    expect(form(r, "Z15:ABZ")).toBe(8_403 + 5_000);
    expect(form(r, "Z17:ABZ")).toBe(1_597 + 950);
    expect(r.complete).toBe(true);
  });

  it("lädt Vorjahreszahlungen für den kumulierten Stand und zeigt die Überzahlung als Klärposten", async () => {
    const r = await report(o.orgId, NEXT);
    expect(form(r, "Z15:ABZ")).toBe(1_597);
    expect(form(r, "Z17:ABZ")).toBe(303);
    expect(r.clarifications).toHaveLength(1);
    expect(r.clarifications[0]).toMatchObject({ code: "OVERPAID", amountCents: 3_100, count: 1 });
    expect(r.clarifications[0]?.text).toBe("Zahlung übersteigt den offenen Posten der ausgeglichenen Buchung");
    expect(r.clarifications[0]?.breakdown.map((b) => b.entryId)).toEqual([p2]);
    expect(r.complete).toBe(false);
    expect(r.header.complete).toBe(false);
    expect(r.values["K:OVERPAID"]).toBe(3_100);
  });

  it("kennzeichnet ein PARTIAL-Jahr und einen späteren Buchführungsbeginn", async () => {
    const p = await mkPostingOrg({ year: Y, start: `${Y}-07-01`, name: "EÜR Teiljahr GmbH" });
    const r = await getEuerReport(p.orgId, { year: Y, formYear: FORM, now: NOW });
    expect(r.header.partial).toBe(true);
    expect(r.header.partialWarning).toBe(REPORT_PARTIAL_WARNING);
    expect(r.header.disclaimer).toBe(REPORT_DISCLAIMER);
    expect(r.notices.map((n) => n.code)).toContain("PERIOD_BEFORE_START");
  });

  it("verlangt eingeschaltete Buchhaltung, ein Geschäftsjahr und gültige Eingaben", async () => {
    const off = await mkPostingOrg({ year: Y, enabled: false, name: "EÜR Aus GmbH" });
    expect(await code(() => getEuerReport(off.orgId, { year: Y, formYear: FORM, now: NOW }))).toBe("NOT_ENABLED");
    expect(await code(() => getEuerReport(o.orgId, { year: 2483, formYear: FORM, now: NOW }))).toBe("FISCAL_YEAR_MISSING");
    expect(await code(() => getEuerReport(o.orgId, { year: 1999, formYear: FORM, now: NOW }))).toBe("VALIDATION");
    expect(await code(() => getEuerReport(o.orgId, { year: Y, formYear: FORM, now: new Date(Number.NaN) }))).toBe("VALIDATION");
  });

  it("liest nur Buchungen der eigenen Firma", async () => {
    const other = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "EÜR Fremd GmbH" });
    const r = await report(other.orgId, Y);
    expect(r.lines).toEqual([]);
    expect(r.complete).toBe(true);
  });
});

describe("EÜR-Bericht: transitive Hülle (Sammelzahlung, Erstattung auf Gutschrift)", () => {
  let o: ReportTestOrg;
  /** Bericht des Jahres Y, bevor die Buchungen des Folgejahres existieren. */
  let yearBefore: EuerReport;

  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "EÜR Hülle GmbH" });
    const inv = (iso: string, net: number, tax: number) =>
      bookJournal(o, iso, [
        { accountNumber: 1400, side: "D", amountCents: net + tax },
        { accountNumber: 8400, side: "C", amountCents: net, taxCode: "UST19" },
        { accountNumber: 1776, side: "C", amountCents: tax, taxCode: "UST19" },
      ]);
    // Sammelzahlung im Vorjahr über zwei Rechnungen (S: 1.000 €, S2: 200 €), Restzahlung 700 € auf S im Folgejahr.
    const s = await inv(`${Y}-04-01`, 84_034, 15_966);
    const s2 = await inv(`${Y}-04-02`, 16_807, 3_193);
    await bookJournal(o, `${Y}-04-20`, [
      { accountNumber: 1200, side: "D", amountCents: 50_000 },
      { accountNumber: 1400, side: "C", amountCents: 30_000, settlesEntryId: s },
      { accountNumber: 1400, side: "C", amountCents: 20_000, settlesEntryId: s2 },
    ]);
    // Erstattung auf eine Gutschrift im Vorjahr: R 238 € bezahlt, Gutschrift 59,50 €, Erstattung 119 € → offen 59,50 €,
    // im Folgejahr bezahlt (ohne die Erstattung wäre das eine Überzahlung).
    const r = await inv(`${Y}-05-01`, 20_000, 3_800);
    await bookJournal(o, `${Y}-05-10`, [
      { accountNumber: 1200, side: "D", amountCents: 23_800 },
      { accountNumber: 1400, side: "C", amountCents: 23_800, settlesEntryId: r },
    ]);
    const credit = await bookJournal(o, `${Y}-06-10`, [
      { accountNumber: 8400, side: "D", amountCents: 5_000, taxCode: "UST19" },
      { accountNumber: 1776, side: "D", amountCents: 950, taxCode: "UST19" },
      { accountNumber: 1400, side: "C", amountCents: 5_950, settlesEntryId: r },
    ]);
    await bookJournal(o, `${Y}-07-10`, [
      { accountNumber: 1400, side: "D", amountCents: 11_900, settlesEntryId: credit },
      { accountNumber: 1200, side: "C", amountCents: 11_900 },
    ]);
    yearBefore = await report(o.orgId, Y);
    // Folgejahr: Restzahlungen.
    await bookJournal(o, `${NEXT}-03-10`, [
      { accountNumber: 1200, side: "D", amountCents: 70_000 },
      { accountNumber: 1400, side: "C", amountCents: 70_000, settlesEntryId: s },
    ]);
    await bookJournal(o, `${NEXT}-04-10`, [
      { accountNumber: 1200, side: "D", amountCents: 5_950 },
      { accountNumber: 1400, side: "C", amountCents: 5_950, settlesEntryId: r },
    ]);
  }, 120_000);

  it("verteilt die Restzahlung nach Sammelzahlung und Erstattung ohne Überzahlung", async () => {
    const n = await report(o.orgId, NEXT);
    expect(n.clarifications).toEqual([]);
    expect(n.complete).toBe(true);
    // Restzahlung 700 € auf S (Basis 840,34/159,66, Stand nach 300 € = 252,10/47,90): 588,24/111,76; Erstattungsfall 50,00/9,50.
    expect(form(n, "Z15:ABZ")).toBe(58_824 + 5_000);
    expect(form(n, "Z17:ABZ")).toBe(11_176 + 950);
  });

  it("rechnet das Jahr Y vollständig und unverändert durch die Buchungen des Folgejahres", async () => {
    const y = await report(o.orgId, Y);
    // S: 300 € → 252,10/47,90; S2 voll 168,07/31,93; R voll 200/38; Erstattung 119 € auf die Gutschrift → −100/−19.
    expect(form(y, "Z15:ABZ")).toBe(25_210 + 16_807 + 20_000 - 10_000);
    expect(form(y, "Z17:ABZ")).toBe(4_790 + 3_193 + 3_800 - 1_900);
    expect(y.clarifications).toEqual([]);
    expect(y.complete).toBe(true);
    expect(y.values).toEqual(yearBefore.values);
    expect(y.valuesSha256).toBe(yearBefore.valuesSha256);
    expect(y.clarifications).toEqual(yearBefore.clarifications);
    expect(y.lines).toEqual(yearBefore.lines);
  });

  it("meldet eine erreichte Rundengrenze der Hülle (nicht vollständig)", async () => {
    const full = await dbInternal.$transaction((tx) => loadEuerData(tx, o.orgId, euerReadWindow(NEXT)));
    expect(full.closureComplete).toBe(true);
    const cut = await dbInternal.$transaction((tx) => loadEuerData(tx, o.orgId, euerReadWindow(NEXT), { maxRounds: 1 }));
    expect(cut.closureComplete).toBe(false);
    expect(cut.entries.length).toBeLessThan(full.entries.length);
  });
});

describe("EÜR-Bericht: mehr als 5.000 Buchungen und mehr als 900 Zahlungen einer Gruppe", () => {
  let o: ReportTestOrg;

  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "EÜR Masse GmbH" });
    const fees = Array.from({ length: 5_100 }, (_, i) => ({
      iso: `${Y}-${String(1 + (i % 11)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`,
      lines: [
        { accountNumber: 4970, side: "D" as const, amountCents: 3, categoryKey: "BANKGEBUEHREN" },
        { accountNumber: 1200, side: "C" as const, amountCents: 3 },
      ],
    }));
    const [s3] = await bulkJournal(o.orgId, [
      { iso: `${Y}-01-15`, lines: [{ accountNumber: 1400, side: "D", amountCents: 9_000 }, { accountNumber: 8120, side: "C", amountCents: 9_000, taxCode: "UST0_AUSFUHR" }] },
      ...fees,
    ]);
    const payments = (year: number, month: number) =>
      Array.from({ length: 600 }, (_, i) => ({
        iso: `${year}-${String(month).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`,
        lines: [
          { accountNumber: 1200, side: "D" as const, amountCents: 10 },
          { accountNumber: 1400, side: "C" as const, amountCents: 10, settlesEntryId: s3 ?? null },
        ],
      }));
    await bulkJournal(o.orgId, [...payments(Y, 6), ...payments(NEXT, 2)], 2_000_000);
  }, 180_000);

  it("summiert alle Buchungen ohne Obergrenze", async () => {
    const r = await report(o.orgId, Y);
    expect(form(r, "Z61:ABZ")).toBe(5_100 * 3);
    expect(lineOf(r, "Z61:ABZ")?.breakdown).toHaveLength(5_100);
    expect(form(r, "Z16:ABZ")).toBe(6_000);
    expect(r.complete).toBe(true);
  }, 60_000);

  it("lädt alle Vorjahreszahlungen der Gruppe in Blöcken (Überzahlung erst nach 300 Zahlungen)", async () => {
    const r = await report(o.orgId, NEXT);
    expect(form(r, "Z16:ABZ")).toBe(3_000);
    expect(r.clarifications.find((c) => c.code === "OVERPAID")?.amountCents).toBe(3_000);
    expect(r.complete).toBe(false);
  }, 60_000);
});
