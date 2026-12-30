/**
 * CSV der Berichte: Semikolon/CRLF, Cent als Dezimalzahl, Berliner Tage, Formelschutz in jeder Textzelle (Kopf, Namen,
 * Hinweise), Kopfzeilen mit Vorerfassungstext, Rundungs- und Verifizierungskennzeichen, Prüfansicht der ZM mit Hinweisen.
 */
import { describe, expect, it } from "vitest";
import type { AssetRegister, RegisterRow } from "@/domain/accounting/asset/register";
import { REPORT_DISCLAIMER, REPORT_PARTIAL_WARNING } from "@/domain/accounting/report/common";
import { aveuerCsv, assetRegisterCsv, euerCsv, gwgRegisterCsv, isoDayDe, summaryCsv, vatReturnCsv, zmOverviewCsv, ZM_NOTICE_TEXT } from "@/domain/accounting/report/csv";
import type { EuerReport } from "@/domain/accounting/report/euer/report";
import { SUMMARY_NOTE, type SummaryReport } from "@/domain/accounting/report/summary";
import type { VatReturnReport } from "@/domain/accounting/report/vat/report";
import type { ZmReport } from "@/domain/accounting/report/zm/report";

/** Zerlegt CSV nach RFC 4180 mit Semikolon (Anführungszeichen, verdoppelte Anführungszeichen, Zeilenumbruch in Zellen). */
const parse = (csv: string): string[][] => {
  expect(csv.endsWith("\r\n")).toBe(true);
  const out: string[][] = [];
  let rec: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < csv.length; i += 1) {
    const c = csv[i];
    if (quoted) {
      if (c === '"' && csv[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ";") {
      rec.push(cell);
      cell = "";
    } else if (c === "\r" && csv[i + 1] === "\n") {
      rec.push(cell);
      out.push(rec);
      rec = [];
      cell = "";
      i += 1;
    } else cell += c;
  }
  return out;
};

const EVIL = "=HYPERLINK(\"x\")";

const euer: EuerReport = {
  year: 2026,
  formYear: 2026,
  formAvailable: true,
  header: { ...{ disclaimer: REPORT_DISCLAIMER, partialWarning: REPORT_PARTIAL_WARNING }, partial: true, complete: false, formYear: 2026, formAvailable: true, taxation: "SOLL", rounding: { mode: "CENT", verified: true, note: "ohne Rundung" } },
  lines: [
    {
      lineKey: "Z15:ABZ", kind: "LINE", line: 15, column: "ABZ", kz: 112, text: "Umsatzsteuerpflichtige Betriebseinnahmen", section: "BE", verified: true, basis: null, euerKey: null,
      amountCents: 123_456, formCents: 123_456,
      breakdown: [
        {
          entryId: "e1", journalNumber: "2026-7", bookingDate: "2026-03-20", origin: "PAYMENT", originId: "p1", settledEntryId: "e0",
          settled: { journalNumber: "2026-3", origin: "INVOICE", originId: "i1" }, lineIds: [], categoryKey: EVIL, euerKey: null, amountCents: 123_456, source: "DISTRIBUTED", redistributed: false, yearShifted: true,
        },
      ],
    },
    {
      lineKey: "Z34:ABZ", kind: "LINE", line: 34, column: "ABZ", kz: 200, text: "-Abschreibungen", section: "BA", verified: false, basis: null, euerKey: null, amountCents: -80_000, formCents: 80_000, breakdown: [],
    },
  ],
  totals: { incomeCents: 123_456, expensesCents: 80_000, notDeductibleCents: 0, surplusCents: 43_456, withdrawalsCents: 0, depositsCents: 5 },
  neutral: { amountCents: 0, breakdown: [] },
  clarifications: [{ code: "OVERPAID", text: EVIL, amountCents: -5, count: 1, breakdown: [] }],
  notices: [{ code: "PERIOD_NOT_ENDED", text: "Das Jahr ist noch nicht beendet" }],
  complete: false,
  values: { "Z15:ABZ": 123_456 },
  valuesSha256: "a".repeat(64),
};

describe("EÜR-CSV", () => {
  const rows = parse(euerCsv(euer));

  it("Kopf, Zeilen, Aufriss, Klärposten, Hinweise und Summen; Cent als Dezimalzahl, Berliner Tag", () => {
    expect(rows[0]).toEqual(["Satzart", "Zeile", "Spalte", "Kennzahl", "Bezeichnung", "Buchung", "Buchungstag", "Herkunft", "Kategorie", "Betrag", "Hinweis"]);
    expect(rows[1]).toEqual(["KOPF", "", "", "", REPORT_DISCLAIMER, "", "", "", "", "", ""]);
    expect(rows[2][4]).toBe(REPORT_PARTIAL_WARNING);
    expect(rows.some((r) => r[0] === "KOPF" && r[4].startsWith("Prüfsumme der Werte (SHA-256): aaaa"))).toBe(true);
    expect(rows.some((r) => r[0] === "KOPF" && r[4] === "unvollständig, Klärposten offen")).toBe(true);
    const z15 = rows.find((r) => r[0] === "ZEILE" && r[1] === "15");
    expect(z15).toEqual(["ZEILE", "15", "abziehbar", "112", "Umsatzsteuerpflichtige Betriebseinnahmen", "", "", "", "", "1234,56", ""]);
    const aufriss = rows.find((r) => r[0] === "AUFRISS");
    expect(aufriss?.slice(5, 8)).toEqual(["2026-7", "20.03.2026", "PAYMENT"]);
    expect(aufriss?.[9]).toBe("1234,56");
    expect(aufriss?.[10]).toBe("Jahr nach 10-Tage-Regel bestätigt");
    expect(rows.find((r) => r[0] === "ZEILE" && r[1] === "34")?.[9]).toBe("800,00");
    expect(rows.find((r) => r[0] === "KLAERPOSTEN")?.[9]).toBe("-0,05");
    expect(rows.find((r) => r[0] === "SUMME" && r[4] === "Überschuss (vorläufig)")?.[9]).toBe("434,56");
    expect(rows.find((r) => r[0] === "SUMME" && r[4] === "Einlagen")?.[9]).toBe("0,05");
    expect(rows.find((r) => r[0] === "HINWEIS")?.[10]).toBe("PERIOD_NOT_ENDED");
  });

  it("neutralisiert Formelzeichen in jeder Textzelle (Kategorie, Klärtext, Bezeichnung mit Minus)", () => {
    expect(rows.find((r) => r[0] === "AUFRISS")?.[8]).toBe(`'${EVIL}`);
    expect(rows.find((r) => r[0] === "KLAERPOSTEN")?.[4]).toBe(`'${EVIL}`);
    expect(rows.find((r) => r[0] === "ZEILE" && r[1] === "34")?.[4]).toBe("'-Abschreibungen");
    expect(rows.find((r) => r[0] === "ZEILE" && r[1] === "34")?.[10]).toBe("Zeilenzuordnung nicht verifiziert");
    for (const r of rows) for (const c of r) expect(/^[=+\-@]/.test(c) && !/^-?\d+,\d\d$|^-?\d+$/.test(c), c).toBe(false);
  });

  it("Zeile mit (teilweise) klassifizierter Zuordnung: Kennzeichen als Hinweis, auch neben „nicht verifiziert“", () => {
    const basis = "Vordruck Anlage EÜR 2026, Zeile 50; Klassifikation, durch die Kanzlei zu bestätigen: betriebliche Steuern als Abgaben";
    const z50 = { ...euer.lines[1], lineKey: "Z50:ABZ", line: 50, kz: 223, text: "Beiträge", verified: true, basis };
    const mixed = parse(euerCsv({ ...euer, lines: [z50, { ...z50, lineKey: "Z51:ABZ", line: 51, verified: false }] }));
    expect(mixed.find((r) => r[0] === "ZEILE" && r[1] === "50")?.[10]).toBe("Klassifikation, durch die Kanzlei zu bestätigen");
    expect(mixed.find((r) => r[0] === "ZEILE" && r[1] === "51")?.[10]).toBe("Zeilenzuordnung nicht verifiziert; Klassifikation, durch die Kanzlei zu bestätigen");
  });
});

const vat: VatReturnReport = {
  year: 2026, period: "2026-03", formYear: 2026, vatPeriod: "MONTH", permanentExtension: false, taxation: "IST", partial: false,
  header: { disclaimer: REPORT_DISCLAIMER, partialWarning: null },
  from: "2026-03-01", to: "2026-03-31", due: "2026-04-10", dueNote: "§ 18 Abs. 1 UStG",
  kz: [{ kz: 81, baseCents: 100_050, taxCents: 19_009 }],
  lines: [
    { line: 10, kind: "BASE_TAX", kz: 81, taxKz: 811, text: EVIL, heading: "Steuerpflichtige Umsätze", baseCents: 100_050, baseEuro: 1000, taxCents: 19_009, notReported: false, note: null, verified: true },
    { line: 23, kind: "BASE", kz: 48, taxKz: null, text: "Umsätze nach § 19", heading: null, baseCents: null, baseEuro: null, taxCents: null, notReported: true, note: "nicht ausgewiesen", verified: false },
  ],
  kz39Cents: null, kz83Cents: 19_009,
  rounding: { base: "TRUNCATE", verified: false, note: "Rundungsrichtung amtlich nicht belegt" },
  notices: [
    { code: "INVOICE_AFTER_FOLLOWING_MONTH", text: "Rechnung nach Ende des Folgemonats", kz: 41, invoiceNumber: "RE-1", targetPeriod: "2026-03" },
    { code: "PERIOD_NOT_ENDED", text: "Der Zeitraum ist noch nicht beendet" },
  ],
  clarifications: [{ code: "KZ_NOT_IN_FORM", text: "Kennzahl nicht in der Formulartabelle", kz: 99, journalEntryId: "j1" }],
  complete: false, values: {}, valuesSha256: "b".repeat(64),
};

describe("USt-VA-CSV", () => {
  const rows = parse(vatReturnCsv(vat));

  it("Zeilen mit Cent und Formularwert in vollen Euro, Kennzahlsummen, Hinweise mit Kz/Rechnung/Zeitraum, Rundung gekennzeichnet", () => {
    expect(rows[0]).toEqual(["Satzart", "Zeile", "Kennzahl", "Kennzahl Steuer", "Bezeichnung", "Bemessungsgrundlage", "Bemessungsgrundlage Formular (volle Euro)", "Steuer", "Hinweis"]);
    expect(rows.find((r) => r[0] === "KOPF" && r[4].includes("Voranmeldungszeitraum"))?.[4]).toContain("01.03.2026 bis 31.03.2026 (monatlich), Versteuerung nach vereinnahmten Entgelten");
    expect(rows.find((r) => r[0] === "KOPF" && r[4].startsWith("Fällig am 10.04.2026"))).toBeDefined();
    const rounding = rows.find((r) => r[0] === "KOPF" && r[4] === "Rundungsrichtung amtlich nicht belegt");
    expect(rounding?.[8]).toBe("Rundung nicht amtlich belegt");
    const z10 = rows.find((r) => r[0] === "ZEILE" && r[1] === "10");
    expect(z10?.slice(2, 4)).toEqual(["81", "811"]);
    expect(z10?.slice(5, 8)).toEqual(["1000,50", "1000", "190,09"]);
    expect(rows.find((r) => r[0] === "ZEILE" && r[1] === "23")?.[8]).toBe("nicht ausgewiesen");
    expect(rows.find((r) => r[0] === "KENNZAHL")?.slice(2, 8)).toEqual(["81", "", "", "1000,50", "", "190,09"]);
    expect(rows.find((r) => r[0] === "HINWEIS" && r[2] === "41")?.[8]).toBe("INVOICE_AFTER_FOLLOWING_MONTH: Kz 41, Rechnung RE-1, zu melden in 2026-03");
    expect(rows.find((r) => r[0] === "KLAERPOSTEN")?.[8]).toBe("KZ_NOT_IN_FORM");
  });

  it("neutralisiert Formelzeichen in der Zeilenbezeichnung", () => {
    // Mit Überschrift beginnt die Zelle mit Text (kein Formelstart), die Formel steht dahinter und bleibt Text.
    expect(rows.find((r) => r[0] === "ZEILE" && r[1] === "10")?.[4]).toBe(`Steuerpflichtige Umsätze: ${EVIL}`);
    const bare = parse(vatReturnCsv({ ...vat, lines: [{ ...vat.lines[0], heading: null }] }));
    expect(bare.find((r) => r[0] === "ZEILE")?.[4]).toBe(`'${EVIL}`);
  });
});

const row = (over: Partial<RegisterRow>): RegisterRow => ({
  id: "a1", number: 1, name: "Schreibtisch", inventoryNo: null, group: "OFFICE", method: "LINEAR", source: "MANUAL", acquisitionDate: "2026-03-10", costCents: 119_000, openingDate: null, openingBookValueCents: null,
  accountNumber: 420, poolYear: null, bookValueStartCents: 0, additionsCents: 119_000, depreciationCents: 27_778, plannedDepreciationCents: 27_778, disposalCents: 0, bookValueEndCents: 91_222, disposal: null, hint: null, ...over,
});

const register: AssetRegister = {
  year: 2026, formYear: 2026, formYearMissing: false, formNote: null,
  assets: [row({}), row({ id: "a2", number: 2, name: EVIL, disposal: { date: "2026-05-02", kind: "SALE" }, disposalCents: 5_000 })],
  groups: {} as AssetRegister["groups"],
  pools: [],
  aveuer: [{ line: 5, kz: 301, text: "Zugänge", kind: "ADDITIONS", group: "OFFICE", formPoolYear: null, poolYear: null, valueCents: 119_000, verified: false }],
  gwg: [
    { source: "ASSET", date: "2026-04-01", costCents: 30_000, accountNumber: 485, assetId: "a3", assetNumber: 3, name: "Monitor", journalEntryId: null, lineId: null, text: null },
    { source: "JOURNAL", date: "2026-04-02", costCents: 40_000, accountNumber: 485, assetId: null, assetNumber: null, name: null, journalEntryId: "j1", lineId: "l1", text: "+Drucker" },
  ],
};

describe("Anlagen-, AVEÜR- und GWG-CSV", () => {
  it("Anlagenverzeichnis: Tage Berlin, Cent dezimal, Abgangsart, Formelschutz im Namen", () => {
    const rows = parse(assetRegisterCsv(register));
    expect(rows[0][0]).toBe("Nr");
    expect(rows).toHaveLength(3);
    expect(rows[1].slice(0, 2)).toEqual(["1", "Schreibtisch"]);
    expect(rows[1][6]).toBe("10.03.2026");
    expect(rows[1][7]).toBe("1190,00");
    expect(rows[2][1]).toContain("'=HYPERLINK");
    expect(rows[2][18]).toBe("02.05.2026");
    expect(rows[2][19]).toBe("Verkauf");
    expect(rows[2][16]).toBe("50,00");
  });

  it("AVEÜR-Zeilen mit Verifizierungskennzeichen, ohne Formulartabelle nur Kopf", () => {
    const rows = parse(aveuerCsv(register));
    expect(rows[1]).toEqual(["5", "301", "Zugänge", "OFFICE", "", "1190,00", "Zeilenzuordnung nicht verifiziert"]);
    expect(parse(aveuerCsv({ ...register, aveuer: null }))).toHaveLength(1);
  });

  it("GWG-Verzeichnis: Anlage und Journalzeile, Formelschutz im Buchungstext", () => {
    const rows = parse(gwgRegisterCsv(register));
    expect(rows[1].slice(0, 4)).toEqual(["Anlagegut", "01.04.2026", "300,00", "485"]);
    expect(rows[2][0]).toBe("Journalbuchung");
    expect(rows[2][6]).toBe("'+Drucker");
  });
});

const summary: SummaryReport = {
  year: 2026, formYear: 2026,
  header: { disclaimer: REPORT_DISCLAIMER, partialWarning: null, partial: false, complete: true, note: SUMMARY_NOTE, formNote: null },
  rows: [
    { rowKey: "INCOME:EINNAHME_19", direction: "INCOME", categoryKey: "EINNAHME_19", label: "Erlöse 19 %", line: null, euerKey: null, monthsCents: [0, 10_000, ...Array<number>(10).fill(0)], totalCents: 10_000, previousTotalCents: 4_000 },
    { rowKey: "EXPENSE:Z34", direction: "EXPENSE", categoryKey: null, label: "=Abschreibung", line: 34, euerKey: null, monthsCents: [...Array<number>(11).fill(0), 2_500], totalCents: 2_500, previousTotalCents: null },
  ],
  monthly: { incomeCents: [0, 10_000, ...Array<number>(10).fill(0)], expensesCents: [...Array<number>(11).fill(0), 2_500], resultCents: [0, 10_000, ...Array<number>(9).fill(0), -2_500] },
  totals: { incomeCents: 10_000, expensesCents: 2_500, resultCents: 7_500 },
  previous: { year: 2025, incomeCents: 4_000, expensesCents: 1_000, resultCents: 3_000, complete: true },
};

describe("Kurzauswertung-CSV", () => {
  it("zwölf Monatsspalten, Summe, Vorjahr, Ergebnis; fester Text keine BWA; Formelschutz in der Bezeichnung", () => {
    const rows = parse(summaryCsv(summary));
    expect(rows[0]).toHaveLength(5 + 12 + 2);
    expect(rows[0].slice(5, 8)).toEqual(["Jan", "Feb", "Mär"]);
    expect(rows.some((r) => r[0] === "KOPF" && r[3].includes("keine BWA"))).toBe(true);
    const inc = rows.find((r) => r[0] === "ZEILE" && r[2] === "EINNAHME_19");
    expect(inc?.slice(5, 7)).toEqual(["0,00", "100,00"]);
    expect(inc?.slice(17)).toEqual(["100,00", "40,00"]);
    const exp = rows.find((r) => r[0] === "ZEILE" && r[1] === "Ausgaben");
    expect(exp?.[3]).toBe("'=Abschreibung");
    expect(exp?.[16]).toBe("25,00");
    expect(exp?.[18]).toBe("");
    const result = rows.find((r) => r[0] === "SUMME" && r[1] === "Ergebnis");
    expect(result?.slice(17)).toEqual(["75,00", "30,00"]);
    expect(result?.[16]).toBe("-25,00");
  });
});

describe("ZM-Prüfansicht", () => {
  const zm: ZmReport = {
    year: 2026, period: "2026-Q1", zmPeriod: "QUARTER" as ZmReport["zmPeriod"], from: new Date("2025-12-31T23:00:00Z"), to: new Date("2026-03-31T22:00:00Z"), due: new Date("2026-04-24T22:00:00Z"),
    complete: true, smallBusiness: false, rounding: { mode: "TRUNCATE", verified: false },
    rows: [{ vatId: "FR12345678901", countryCode: "FR", kind: "L", cents: 100_099, euro: 1000 }],
    clarify: [{ code: "ZM_VAT_ID_MISSING", reason: "MISSING", kind: "S", cents: 5_000, invoiceNumber: "RE-9" }],
    warnings: [{ code: "ZM_MONTHLY_REQUIRED", reason: "PRIOR_QUARTER", month: null, priorYear: 2025, priorQuarter: 4, due: null }],
    notices: [
      { code: "INVOICE_AFTER_FOLLOWING_MONTH", invoiceNumber: "RE-7" },
      { code: "SERVICE_DATE_MISSING", invoiceNumber: "RE-8" },
      { code: "ZM_SERVICES_QUARTER_MONTH", invoiceNumber: null },
    ],
    values: {}, valuesSha256: "c".repeat(64),
  };

  it("Zeilen, Klärposten, Warnung und alle Hinweise mit festen Texten; Rundung als nicht belegt gekennzeichnet; due als Berliner Tag", () => {
    const rows = parse(zmOverviewCsv(zm));
    expect(rows[0]).toEqual(["Satzart", "USt-IdNr.", "Art", "Betrag", "Betrag volle Euro", "Bezeichnung", "Hinweis"]);
    expect(rows[1][5]).toContain("Fälligkeit 25.04.2026");
    expect(rows.find((r) => r[0] === "KOPF" && r[5].startsWith("Beträge in vollen Euro"))?.[6]).toBe("Rundungsrichtung amtlich nicht belegt");
    expect(rows.find((r) => r[0] === "ZEILE")).toEqual(["ZEILE", "FR12345678901", "L", "1000,99", "1000", "", ""]);
    expect(rows.find((r) => r[0] === "KLAERPOSTEN")?.slice(2, 7)).toEqual(["S", "50,00", "", "USt-IdNr. des Kunden fehlt", "ZM_VAT_ID_MISSING: Rechnung RE-9"]);
    expect(rows.find((r) => r[0] === "WARNUNG")?.[6]).toBe("ZM_MONTHLY_REQUIRED");
    const notices = rows.filter((r) => r[0] === "HINWEIS");
    expect(notices.map((r) => r[6])).toEqual(["INVOICE_AFTER_FOLLOWING_MONTH: Rechnung RE-7", "SERVICE_DATE_MISSING: Rechnung RE-8", "ZM_SERVICES_QUARTER_MONTH"]);
    expect(notices[0][5]).toBe(ZM_NOTICE_TEXT.INVOICE_AFTER_FOLLOWING_MONTH);
  });
});

describe("isoDayDe", () => {
  it("wandelt Kalendertage, lässt anderes unverändert", () => {
    expect(isoDayDe("2026-03-05")).toBe("05.03.2026");
    expect(isoDayDe(null)).toBeNull();
    expect(isoDayDe("2026-Q1")).toBe("2026-Q1");
  });
});
