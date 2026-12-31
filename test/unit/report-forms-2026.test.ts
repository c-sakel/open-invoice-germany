import { describe, expect, it } from "vitest";
import { EUER_KEY_LIST, type EuerKey } from "@/domain/accounting/chart/euer-keys";
import { LEDGER_KINDS } from "@/schemas/accounting";
import { CLASSIFICATION_BASIS, EUER_LINES_2026, euerLine2026, resolveEuerLine } from "@/domain/accounting/report/euer/lines-2026";
import { AVEUER_LINES_2026 } from "@/domain/accounting/report/euer/aveuer-2026";
import { USTVA_2026, USTVA_LINES_2026, USTVA_PREPAYMENT_LINES_2026, ustvaLineByKz } from "@/domain/accounting/report/vat/ustva-2026";
import { EUER_FORM_YEARS, euerForms, ustvaForms, USTVA_FORM_YEARS } from "@/domain/accounting/report/forms";
import { CHART_OPEN_POINTS, FORM_SOURCES, LAW_SOURCES, ROUNDING, ZM_CSV } from "@/domain/accounting/report/forms/sources";

const EXPECTED_EUER: ReadonlyArray<[number, Record<string, number>]> = [
  [12, { ABZ: 111 }], [15, { ABZ: 112 }], [16, { ABZ: 103 }], [17, { ABZ: 140 }], [18, { ABZ: 141 }], [19, { ABZ: 102 }],
  [20, { ABZ: 106 }], [21, { ABZ: 108 }], [29, { ABZ: 100 }], [30, { ABZ: 110 }], [33, { ABZ: 131 }], [34, { ABZ: 130 }],
  [37, { ABZ: 132 }], [38, { ABZ: 137 }], [39, { ABZ: 135 }], [40, { ABZ: 150 }], [42, { ABZ: 151 }], [44, { ABZ: 280 }],
  [45, { ABZ: 221 }], [46, { ABZ: 281 }], [47, { ABZ: 194 }], [48, { ABZ: 222 }], [49, { ABZ: 225 }], [50, { ABZ: 223 }],
  [51, { ABZ: 228 }], [52, { ABZ: 229 }], [55, { ABZ: 224 }], [57, { ABZ: 234 }], [58, { ABZ: 185 }], [59, { ABZ: 186 }],
  [61, { ABZ: 183 }], [63, { NICHT_ABZ: 164, ABZ: 174 }], [64, { NICHT_ABZ: 165, ABZ: 175 }], [65, { ABZ: 171 }],
  [68, { NICHT_ABZ: 168, ABZ: 177 }], [69, { ABZ: 144 }], [70, { ABZ: 145 }], [71, { ABZ: 146 }], [72, { ABZ: 147 }], [107, { ABZ: 122 }],
  [108, { ABZ: 123 }],
];

type Input = Parameters<typeof resolveEuerLine>[0];
const base: Input = { euerKey: null, taxCode: null, categoryKey: null, accountKind: "EXPENSE", side: "D", smallBusiness: false };
function r(p: Partial<Input>) {
  return resolveEuerLine({ ...base, ...p });
}
function lineOf(p: Partial<Input>): [number, string] | string {
  const res = r(p);
  return res.status === "LINE" ? [res.line, res.column] : res.status;
}

describe("Anlage EÜR 2026: Zeilen und Kennzahlen", () => {
  it("enthält genau die geplanten Zeilen mit Kz, Text und Prüfvermerk", () => {
    expect(EUER_LINES_2026.map((l) => l.line)).toEqual(EXPECTED_EUER.map(([line]) => line));
    for (const [line, kz] of EXPECTED_EUER) {
      const l = euerLine2026(line);
      expect(l, `Zeile ${line}`).not.toBeNull();
      expect(l?.kz).toEqual(kz);
      expect(l?.text.length).toBeGreaterThan(3);
      // Zeile 72 nur nach der Anleitung, nicht am Vordruck geprüft: ausdrücklich so gekennzeichnet.
      expect(l?.verified, `Zeile ${line}`).toBe(line !== 72);
      if (line !== 72) expect(l?.page).toBeGreaterThan(0);
    }
  });

  it("Kennzahlen sind eindeutig", () => {
    const all = EUER_LINES_2026.flatMap((l) => Object.values(l.kz));
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("resolveEuerLine", () => {
  it("löst jeden EÜR-Schlüssel auf (eindeutig, AMBIGUOUS nur dokumentiert, NEUTRAL für NEUTRAL_*)", () => {
    const ambiguousAllowed: EuerKey[] = ["BA_RAUM", "BA_REISE", "BA_KFZ"];
    for (const key of EUER_KEY_LIST) {
      const res = r({ euerKey: key, accountKind: key.startsWith("BE_") ? "REVENUE" : "EXPENSE", side: key.startsWith("BE_") ? "C" : "D" });
      if (key.startsWith("NEUTRAL_")) {
        expect(res.status, key).toBe("NEUTRAL");
      } else if (ambiguousAllowed.includes(key)) {
        expect(res.status, key).toBe("AMBIGUOUS");
        if (res.status === "AMBIGUOUS") expect(res.reason.length).toBeGreaterThan(10);
      } else {
        expect(res.status, key).toBe("LINE");
        if (res.status === "LINE") {
          expect(euerLine2026(res.line), key).not.toBeNull();
          expect(res.kz).toBe(euerLine2026(res.line)?.kz[res.column]);
          expect(res.basis.length).toBeGreaterThan(5);
        }
      }
    }
  });

  it("Grundzuordnungen nach Vordruck", () => {
    expect(lineOf({ euerKey: "BE_UMSATZ_STPFL", taxCode: "UST19" })).toEqual([15, "ABZ"]);
    expect(lineOf({ euerKey: "BE_UMSATZ_STFREI", taxCode: "UST0_IGL" })).toEqual([16, "ABZ"]);
    // Regelbesteuert, Konto „steuerpflichtig“, aber bekannter Ausgangsschlüssel mit 0 % → Zeile 16 (Vordruck: 0 % und steuerfrei);
    // ohne Schlüssel oder mit Eingangsschlüssel weiter Zeile 15.
    expect(lineOf({ euerKey: "BE_UMSATZ_STPFL", taxCode: "UST0_IGL" })).toEqual([16, "ABZ"]);
    expect(lineOf({ euerKey: "BE_UMSATZ_STPFL", taxCode: null })).toEqual([15, "ABZ"]);
    expect(lineOf({ euerKey: "BE_UMSATZ_STPFL", taxCode: "VST19" })).toEqual([15, "ABZ"]);
    expect(lineOf({ euerKey: "BE_UST_VEREINNAHMT", taxCode: "UST19", accountKind: "TAX" })).toEqual([17, "ABZ"]);
    expect(lineOf({ euerKey: "BE_ENTNAHME_KFZ" })).toEqual([20, "ABZ"]);
    expect(lineOf({ euerKey: "BE_ENTNAHME_SONST" })).toEqual([21, "ABZ"]);
    expect(lineOf({ euerKey: "BE_ANLAGE_ABGANG" })).toEqual([19, "ABZ"]);
    expect(lineOf({ euerKey: "BA_AFA_IMMATERIELL" })).toEqual([33, "ABZ"]);
    expect(lineOf({ euerKey: "BA_AFA_BEWEGLICH" })).toEqual([34, "ABZ"]);
    expect(lineOf({ euerKey: "BA_GWG" })).toEqual([37, "ABZ"]);
    expect(lineOf({ euerKey: "BA_SAMMELPOSTEN" })).toEqual([38, "ABZ"]);
    expect(lineOf({ euerKey: "BA_RESTBUCHWERT" })).toEqual([39, "ABZ"]);
    expect(lineOf({ euerKey: "BA_VORSTEUER", accountKind: "TAX" })).toEqual([58, "ABZ"]);
    expect(lineOf({ euerKey: "BA_BANK" })).toEqual([61, "ABZ"]);
    expect(lineOf({ euerKey: "BA_LEASING" })).toEqual([48, "ABZ"]);
    // Anleitung Zeile 30 nennt Provisionen wörtlich als bezogene Fremdleistungen.
    expect(lineOf({ euerKey: "BA_PROVISION" })).toEqual([30, "ABZ"]);
    expect(lineOf({ euerKey: "BA_ZINSEN" })).toEqual([57, "ABZ"]);
    expect(lineOf({ euerKey: "BA_GESCHENKE_ABZ" })).toEqual([63, "ABZ"]);
    expect(lineOf({ euerKey: "BA_GESCHENKE_NICHT_ABZ" })).toEqual([63, "NICHT_ABZ"]);
    expect(lineOf({ euerKey: "BA_BEWIRTUNG_ABZ" })).toEqual([64, "ABZ"]);
    expect(lineOf({ euerKey: "BA_BEWIRTUNG_NICHT_ABZ" })).toEqual([64, "NICHT_ABZ"]);
  });

  it("Kleinunternehmer → Zeile 12", () => {
    expect(lineOf({ euerKey: "BE_UMSATZ_STFREI", taxCode: "UST0_KU", accountKind: "REVENUE", side: "C" })).toEqual([12, "ABZ"]);
    const res = r({ euerKey: "BE_UMSATZ_STFREI", taxCode: "UST0_KU" });
    expect(res.status === "LINE" && res.kz).toBe(111);
  });

  it("Gewerbesteuer → Zeile 68 nicht abziehbar (Kz 168)", () => {
    const res = r({ euerKey: "BA_GEWERBESTEUER", taxCode: "NO_VST" });
    expect(res).toMatchObject({ status: "LINE", line: 68, column: "NICHT_ABZ", kz: 168 });
  });

  it("Sonstige Erträge und Zinsen nach Steuersatz", () => {
    expect(lineOf({ euerKey: "BE_SONSTIGE", taxCode: "UST19" })).toEqual([15, "ABZ"]);
    expect(lineOf({ euerKey: "BE_SONSTIGE", taxCode: null })).toEqual([16, "ABZ"]);
    expect(lineOf({ euerKey: "BE_ZINSEN", taxCode: "UST7" })).toEqual([15, "ABZ"]);
    expect(lineOf({ euerKey: "BE_ZINSEN", taxCode: null })).toEqual([16, "ABZ"]);
    expect(lineOf({ euerKey: "BE_ZINSEN", taxCode: "UST0_NICHT_STEUERBAR" })).toEqual([16, "ABZ"]);
    expect(lineOf({ euerKey: "BE_SONSTIGE", taxCode: "UNBEKANNT" })).toBe("AMBIGUOUS");
  });

  it("Raumkosten nach Kategorie", () => {
    expect(lineOf({ euerKey: "BA_RAUM", categoryKey: "MIETE" })).toEqual([40, "ABZ"]);
    expect(lineOf({ euerKey: "BA_RAUM", categoryKey: "STROM_GAS_WASSER" })).toEqual([42, "ABZ"]);
    expect(lineOf({ euerKey: "BA_RAUM", categoryKey: "REINIGUNG" })).toEqual([42, "ABZ"]);
    expect(lineOf({ euerKey: "BA_RAUM", categoryKey: null })).toBe("AMBIGUOUS");
    expect(lineOf({ euerKey: "BA_RAUM", categoryKey: "SONSTIGER_AUFWAND" })).toBe("AMBIGUOUS");
  });

  it("Reisekosten nach Kategorie", () => {
    expect(lineOf({ euerKey: "BA_REISE", categoryKey: "UEBERNACHTUNG" })).toEqual([45, "ABZ"]);
    expect(lineOf({ euerKey: "BA_REISE", categoryKey: "FAHRTKOSTEN" })).toEqual([71, "ABZ"]);
    expect(lineOf({ euerKey: "BA_REISE", categoryKey: "VERPFLEGUNGSMEHRAUFWAND" })).toEqual([65, "ABZ"]);
    expect(lineOf({ euerKey: "BA_REISE", categoryKey: "REISEKOSTEN" })).toBe("AMBIGUOUS");
  });

  it("Kfz-Kosten nach Kategorie", () => {
    expect(lineOf({ euerKey: "BA_KFZ", categoryKey: "KFZ_LEASING" })).toEqual([69, "ABZ"]);
    expect(lineOf({ euerKey: "BA_KFZ", categoryKey: "KFZ_STEUER" })).toEqual([70, "ABZ"]);
    expect(lineOf({ euerKey: "BA_KFZ", categoryKey: "KFZ_VERSICHERUNG" })).toEqual([70, "ABZ"]);
    expect(lineOf({ euerKey: "BA_KFZ", categoryKey: "KFZ_BETRIEB" })).toEqual([71, "ABZ"]);
    expect(lineOf({ euerKey: "BA_KFZ", categoryKey: "KFZ_REPARATUR" })).toEqual([71, "ABZ"]);
    expect(lineOf({ euerKey: "BA_KFZ", categoryKey: "KFZ_PRIVATFAHRZEUG" })).toEqual([72, "ABZ"]);
    expect(lineOf({ euerKey: "BA_KFZ", categoryKey: null })).toBe("AMBIGUOUS");
  });

  it("USt-Zahlung: Haben-Saldo → 18 (Erstattung), Soll → 59", () => {
    expect(lineOf({ euerKey: "BA_UST_ZAHLUNG", accountKind: "TAX", side: "C" })).toEqual([18, "ABZ"]);
    expect(lineOf({ euerKey: "BA_UST_ZAHLUNG", accountKind: "TAX", side: "D" })).toEqual([59, "ABZ"]);
  });

  it("Klassifikationen ohne wörtliche Deckung tragen die Kanzlei-Begründung mit Grund", () => {
    expect(CLASSIFICATION_BASIS).toBe("Klassifikation, durch die Kanzlei zu bestätigen");
    const cases: ReadonlyArray<[Partial<Input>, number]> = [
      [{ euerKey: "BA_SOFTWARE" }, 51],
      [{ euerKey: "BA_BANK" }, 61],
      [{ euerKey: "BA_SONSTIGE" }, 61],
      [{ euerKey: "BA_STEUERN" }, 50],
      [{ euerKey: "BA_RAUM", categoryKey: "STROM_GAS_WASSER" }, 42],
      [{ euerKey: "BA_RAUM", categoryKey: "REINIGUNG" }, 42],
    ];
    for (const [c, expectedLine] of cases) {
      const res = r(c);
      expect(res, JSON.stringify(c)).toMatchObject({ status: "LINE", line: expectedLine });
      if (res.status === "LINE") {
        expect(res.basis.startsWith(`${CLASSIFICATION_BASIS}: `), JSON.stringify(c)).toBe(true);
        expect(res.basis.length).toBeGreaterThan(CLASSIFICATION_BASIS.length + 5);
      }
    }
    const literal: Partial<Input>[] = [
      { euerKey: "BA_VORSTEUER", taxCode: "VST19", accountKind: "TAX" },
      { euerKey: "BA_ZINSEN" },
      { euerKey: "BA_PROVISION" },
      { euerKey: "BA_GEWERBESTEUER" },
      { euerKey: "BA_RAUM", categoryKey: "MIETE" },
    ];
    for (const c of literal) {
      const res = r(c);
      expect(res.status === "LINE" && /^(Anleitung zur|Vordruck) Anlage EÜR 2026, Zeile \d+$/.test(res.basis), JSON.stringify(c)).toBe(true);
    }
  });

  it("§ 13b und ig. Erwerb: Steuer und Vorsteuer neutral (Anleitung Zeilen 17 und 58)", () => {
    for (const taxCode of ["RC13B_EU", "RC13B_OTHER", "IGE19", "IGE7"]) {
      const out = r({ euerKey: "BE_UST_VEREINNAHMT", taxCode, accountKind: "TAX", side: "C" });
      const input = r({ euerKey: "BA_VORSTEUER", taxCode, accountKind: "TAX", side: "D" });
      expect(out.status, taxCode).toBe("NEUTRAL");
      expect(input.status, taxCode).toBe("NEUTRAL");
      if (out.status === "NEUTRAL") expect(out.reason).toContain("Zeilen 17 und 58");
    }
    expect(lineOf({ euerKey: "BE_UST_VEREINNAHMT", taxCode: "UST7", accountKind: "TAX", side: "C" })).toEqual([17, "ABZ"]);
    expect(lineOf({ euerKey: "BA_VORSTEUER", taxCode: "EUST", accountKind: "TAX" })).toEqual([58, "ABZ"]);
  });

  it("Kleinunternehmer: Einnahmen ohne Umsatzsteuer → Zeile 12, regelbesteuerte → 15, Zeilen 19–21 unverändert", () => {
    const ku = { smallBusiness: true } as const;
    expect(lineOf({ ...ku, euerKey: "BE_UMSATZ_STFREI", taxCode: null })).toEqual([12, "ABZ"]);
    expect(lineOf({ ...ku, euerKey: "BE_UMSATZ_STFREI", taxCode: "UST0_NICHT_STEUERBAR" })).toEqual([12, "ABZ"]);
    expect(lineOf({ ...ku, euerKey: "BE_UMSATZ_STPFL", taxCode: "UST0_KU" })).toEqual([12, "ABZ"]);
    expect(lineOf({ ...ku, euerKey: "BE_UMSATZ_STPFL", taxCode: null })).toEqual([12, "ABZ"]);
    expect(lineOf({ ...ku, euerKey: "BE_UMSATZ_STPFL", taxCode: "UST19" })).toEqual([15, "ABZ"]);
    expect(lineOf({ ...ku, euerKey: "BE_UMSATZ_STPFL", taxCode: "UNBEKANNT" })).toBe("AMBIGUOUS");
    expect(lineOf({ ...ku, euerKey: "BE_SONSTIGE", taxCode: null })).toEqual([12, "ABZ"]);
    expect(lineOf({ ...ku, euerKey: "BE_ZINSEN", taxCode: null })).toEqual([12, "ABZ"]);
    expect(lineOf({ ...ku, euerKey: "BE_SONSTIGE", taxCode: "UST19" })).toEqual([15, "ABZ"]);
    expect(lineOf({ ...ku, accountKind: "LIABILITY", taxCode: "UST0_KU", side: "C" })).toEqual([12, "ABZ"]);
    expect(lineOf({ ...ku, accountKind: "LIABILITY", taxCode: "UST19", side: "C" })).toEqual([15, "ABZ"]);
    expect(lineOf({ ...ku, euerKey: "BE_ANLAGE_ABGANG" })).toEqual([19, "ABZ"]);
    expect(lineOf({ ...ku, euerKey: "BE_ENTNAHME_KFZ" })).toEqual([20, "ABZ"]);
    expect(lineOf({ ...ku, euerKey: "BE_ENTNAHME_SONST" })).toEqual([21, "ABZ"]);
    expect(lineOf({ ...ku, euerKey: "BA_UST_ZAHLUNG", accountKind: "TAX", side: "C" })).toEqual([18, "ABZ"]);
    // ohne Kleinunternehmer-Kennzeichen unverändert
    expect(lineOf({ euerKey: "BE_ZINSEN", taxCode: null })).toEqual([16, "ABZ"]);
    expect(lineOf({ accountKind: "LIABILITY", taxCode: "UST0_KU", side: "C" })).toEqual([12, "ABZ"]);
  });

  it("ohne Schlüssel: Erfolgs-/Steuerkonto → KEY_MISSING, sonst NEUTRAL", () => {
    for (const kind of LEDGER_KINDS) {
      const res = r({ euerKey: null, accountKind: kind });
      if (kind === "REVENUE" || kind === "EXPENSE" || kind === "TAX") expect(res.status, kind).toBe("KEY_MISSING");
      else expect(res.status, kind).toBe("NEUTRAL");
    }
    expect(r({ euerKey: "GIBT_ES_NICHT", accountKind: "EXPENSE" }).status).toBe("KEY_MISSING");
    expect(r({ euerKey: "GIBT_ES_NICHT", accountKind: "ASSET" }).status).toBe("KEY_MISSING");
    expect(r({ euerKey: "GIBT_ES_NICHT", accountKind: "LIABILITY", taxCode: "UST19" }).status).toBe("KEY_MISSING");
  });

  it("erhaltene Anzahlung (Verbindlichkeit mit Ausgangs-Steuerschlüssel) zählt nach Steuersatz", () => {
    expect(lineOf({ accountKind: "LIABILITY", taxCode: "UST19", side: "C" })).toEqual([15, "ABZ"]);
    expect(lineOf({ accountKind: "LIABILITY", taxCode: "UST0_IGL", side: "C" })).toEqual([16, "ABZ"]);
    expect(lineOf({ accountKind: "LIABILITY", taxCode: "VST19", side: "C" })).toBe("NEUTRAL");
  });
});

describe("Anlage AVEÜR 2026", () => {
  const byLine = new Map(AVEUER_LINES_2026.map((l) => [l.line, l]));
  it("enthält die Zeilen 34–46, 48–61, 63–82 mit Kz und Prüfvermerk", () => {
    const expected = [
      ...range(34, 46),
      ...range(48, 61),
      ...range(63, 82),
    ];
    expect(AVEUER_LINES_2026.map((l) => l.line)).toEqual(expected);
    for (const l of AVEUER_LINES_2026) {
      expect(l.kz, `Zeile ${l.line}`).toBeGreaterThan(0);
      expect(l.verified).toBe(true);
      expect(l.text.length).toBeGreaterThan(3);
    }
  });

  it("Kennzahlen am Vordruck", () => {
    expect(byLine.get(37)).toMatchObject({ kz: 324, group: "INTANGIBLE", kind: "DEPRECIATION", euerLine: 33 });
    expect(byLine.get(44)).toMatchObject({ kz: 404, group: "VEHICLE", kind: "DEPRECIATION" });
    expect(byLine.get(52)).toMatchObject({ kz: 414, group: "OFFICE", kind: "DEPRECIATION" });
    expect(byLine.get(59)).toMatchObject({ kz: 424, group: "OTHER", kind: "DEPRECIATION" });
    expect(byLine.get(63)).toMatchObject({ kz: 490, kind: "TOTAL_DEPRECIATION_MOVABLE", euerLine: 34 });
    expect(byLine.get(64)).toMatchObject({ kz: 432, kind: "POOL_FORMATION", poolYear: 2026 });
    expect(byLine.get(81)).toMatchObject({ kz: 474, kind: "POOL_RELEASE", poolYear: 2022 });
    expect(byLine.get(82)).toMatchObject({ kz: 499, kind: "TOTAL_POOL_RELEASE", euerLine: 38 });
    for (const l of [38, 45, 53, 60]) expect(byLine.get(l)).toMatchObject({ kind: "DISPOSALS", euerLine: 39 });
  });
});

describe("USt-Voranmeldung 2026", () => {
  const expected: ReadonlyArray<[number, number]> = [
    [81, 13], [86, 14], [41, 19], [43, 22], [21, 35], [60, 34], [45, 36], [46, 30], [47, 30], [84, 32], [85, 32],
    [89, 25], [93, 26], [66, 38], [61, 39], [62, 40], [67, 41], [39, 49], [83, 50],
  ];
  it("Kennzahlen mit Zeilen", () => {
    for (const [kz, line] of expected) expect(ustvaLineByKz(kz)?.line, `Kz ${kz}`).toBe(line);
    for (const l of USTVA_LINES_2026) {
      expect(l.verified, `Zeile ${l.line}`).toBe(true);
      expect(l.text.length).toBeGreaterThan(3);
    }
  });

  it("Arten und Rechenregeln", () => {
    expect(ustvaLineByKz(81)).toMatchObject({ kind: "BASE_TAX", kz: 81, taxKz: null });
    expect(ustvaLineByKz(46)).toMatchObject({ kind: "BASE_TAX", kz: 46, taxKz: 47 });
    expect(ustvaLineByKz(41)).toMatchObject({ kind: "BASE" });
    expect(ustvaLineByKz(66)).toMatchObject({ kind: "INPUT" });
    const computed = USTVA_LINES_2026.filter((l) => l.kind === "COMPUTED").map((l) => l.line);
    expect(computed).toEqual([37, 45, 48, 49, 50]);
    expect(USTVA_LINES_2026.find((l) => l.line === 37)?.rule).toEqual({ op: "SUM_TAX_OF_LINES", lines: [13, 14, 15, 16, 17, 18, 25, 26, 27, 28, 29, 30, 31, 32] });
    expect(USTVA_LINES_2026.find((l) => l.line === 45)?.rule).toEqual({ op: "LINE_MINUS_LINES", from: 37, minus: [38, 39, 40, 41, 42, 43, 44] });
    expect(USTVA_LINES_2026.find((l) => l.line === 48)?.rule).toEqual({ op: "SUM_OF_LINES", lines: [45, 46, 47] });
    expect(USTVA_LINES_2026.find((l) => l.line === 49)?.rule).toEqual({ op: "DEDUCT_SPECIAL_PREPAYMENT" });
    expect(USTVA_LINES_2026.find((l) => l.line === 50)?.rule).toEqual({ op: "LINE_MINUS_LINES", from: 48, minus: [49] });
    expect(USTVA_2026.amounts).toEqual({ base: "WHOLE_EURO", tax: "CENT", verified: true });
  });

  it("USt 1 H Zeilen 8/9 (Kz 38)", () => {
    expect(USTVA_PREPAYMENT_LINES_2026.map((l) => [l.line, l.kz])).toEqual([[8, null], [9, 38]]);
    expect(USTVA_PREPAYMENT_LINES_2026.map((l) => l.rule)).toEqual([
      { op: "PRIOR_YEAR_KZ83_PLUS_KZ39" },
      { op: "ONE_ELEVENTH_OF_LINE", from: 8, negativeToZero: true },
    ]);
  });
});

describe("Quellen und Register", () => {
  it("Quellen mit Prüfsummen", () => {
    expect(FORM_SOURCES.ANLAGE_EUER_2026.sha256).toBe("03d3033acc5c5a126729e58743128596ae39193759c55b207872da9432b83a8f");
    expect(FORM_SOURCES.USTVA_2026.sha256).toBe("82e7d63a0faec542bb184acb438eaf4ce90a2d7db067bb47f92ae13b4b17613d");
    for (const law of LAW_SOURCES) {
      expect(law.sha256, law.ref).toMatch(/^[0-9a-f]{64}$/);
      expect(law.retrieved).toBe("2026-11-30");
    }
  });

  it("Rundung bleibt ungeprüft, ZM-Kopf byte-genau", () => {
    expect(ROUNDING).toMatchObject({ vatBase: "TRUNCATE", zm: "TRUNCATE", verified: false });
    expect(ZM_CSV.versionLines).toEqual(["#v3.0", "#ve3.2.1"]);
    expect(ZM_CSV.header).toBe("Umsatzsteuer-Identifikationsnummer (USt-IdNr.),Summe (Euro),Art der Leistung");
    expect(ZM_CSV.maxLines).toBe(1500);
    expect(CHART_OPEN_POINTS.SKR04_WITHDRAWAL_GOODS_7).toMatchObject({ number: null, verified: false });
  });

  it("Register je Formularjahr, ohne 2027", () => {
    expect(EUER_FORM_YEARS).toEqual([2026]);
    expect(USTVA_FORM_YEARS).toEqual([2026, 2027]);
    expect(euerForms(2026)?.euer.lines).toBe(EUER_LINES_2026);
    expect(ustvaForms(2026)?.ustva.lines).toBe(USTVA_LINES_2026);
    expect(ustvaForms(2026)?.unverifiedNote).toBeNull();
    expect(euerForms(2027)).toBeNull();
    for (const year of [2025, 2028]) expect([euerForms(year), ustvaForms(year)]).toEqual([null, null]);
  });
});

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}
