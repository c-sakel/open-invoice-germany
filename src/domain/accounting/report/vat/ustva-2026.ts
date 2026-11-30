/**
 * Umsatzsteuer-Voranmeldung 2026 (USt 1 A) und Anmeldung der Sondervorauszahlung 2026 (USt 1 H): Kennzahlen, Zeilen und
 * Rechenregeln, die die Auswertung befüllt (rein).
 *
 * Prüfnotiz: Quelle FORM_SOURCES.USTVA_2026 (BMF 29.12.2025, Vordrucke „Dezember 2025“), abgerufen 2026-11-30, SHA-256
 * geprüft. Jede Zeile (Nummer, Kennzahl, Text) gegen `pdftotext -layout` geprüft: USt 1 A Seite 1 = PDF-Seite 4
 * (Zeilen 13–20), Seite 2 = PDF-Seite 5 (Zeilen 21–41), Seite 3 = PDF-Seite 6 (Zeilen 42–50), USt 1 H = PDF-Seite 7.
 * Texte wörtlich, Zeilenumbrüche und Silbentrennung entfernt. Abschnitt A heißt „Steuerpflichtige Lieferungen, sonstige
 * Leistungen und unentgeltliche Wertabgaben“ (Zeilen 13/14 umfassen Wertabgaben). Zeile 23 (Kz 48) umfasst ausdrücklich
 * § 19 Abs. 1 UStG. Anleitung USt 1 E (PDF-Seite 8): Bemessungsgrundlagen „nur Beträge in vollen Euro“, Umsatzsteuer und
 * Vorsteuer „stets auch ... Centbeträge“; Rundungsrichtung siehe forms/sources.ts ROUNDING.
 * Zeile 50 = Zeile 48 abzüglich Zeile 49: Zeile 49 heißt „Abzug der festgesetzten Sondervorauszahlung“ (USt 1 E Zeile 49,
 * PDF-Seite 15: „ziehen Sie ... ab“). USt 1 H Zeilen 8/9 und Beispiel USt 5 E (PDF-Seite 16): Summe der Kz 83 des Vorjahres
 * zuzüglich Kz 39 des Vorjahres, davon 1/11 = Kz 38; ein Überschuss ergibt 0 €.
 */
import type { UstvaFormLine, UstvaLineKind, UstvaMarkLine, UstvaRule } from "../forms/types";

function u(
  line: number,
  kind: UstvaLineKind,
  kz: number | null,
  taxKz: number | null,
  text: string,
  page: number,
  extra: { heading?: string; rule?: UstvaRule; note?: string } = {},
): UstvaFormLine {
  return { line, kind, kz, taxKz, text, ...extra, verified: true, source: "USTVA_2026", page };
}

const A = "A. Steuerpflichtige Lieferungen, sonstige Leistungen und unentgeltliche Wertabgaben – Steuerpflichtige Umsätze";
const B_IGL = "B. Steuerfreie Lieferungen, sonstige Leistungen und unentgeltliche Wertabgaben – Innergemeinschaftliche Lieferungen (§ 4 Nummer 1 Buchstabe b UStG)";
const C = "C. Innergemeinschaftliche Erwerbe – Steuerpflichtige innergemeinschaftliche Erwerbe";
const D = "D. Leistungsempfänger als Steuerschuldner (§ 13b UStG)";
const E = "E. Ergänzende Angaben zu Umsätzen";
const F = "F. Abziehbare Vorsteuerbeträge und Berichtigung des Vorsteuerabzugs";
const H = "H. Vorauszahlung/Überschuss";

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

export const USTVA_LINES_2026: readonly UstvaFormLine[] = [
  u(13, "BASE_TAX", 81, null, "zum Steuersatz von 19 %", 4, { heading: A }),
  u(14, "BASE_TAX", 86, null, "zum Steuersatz von 7 %", 4, { heading: A }),
  u(19, "BASE", 41, null, "an Abnehmer mit Umsatzsteuer-Identifikationsnummer", 4, { heading: B_IGL }),
  u(22, "BASE", 43, null, "Weitere steuerfreie Umsätze mit Vorsteuerabzug z. B. Ausfuhrlieferungen, Umsätze nach § 4 Nummer 2 bis 7 UStG, Umsätze nach Verordnungen der EU", 5),
  u(23, "BASE", 48, null, "Steuerfreie Umsätze ohne Vorsteuerabzug z. B. Umsätze nach § 4 Nummer 8 bis 29 oder § 19 Absatz 1 UStG", 5, {
    note: "Journalzeilen tragen für Umsätze nach § 19 UStG keine Kennzahl; die Auswertung weist Kz 48 nicht aus",
  }),
  u(25, "BASE_TAX", 89, null, "zum Steuersatz von 19 %", 5, { heading: C }),
  u(26, "BASE_TAX", 93, null, "zum Steuersatz von 7 %", 5, { heading: C }),
  u(30, "BASE_TAX", 46, 47, "Sonstige Leistungen nach § 3a Absatz 2 UStG eines im übrigen Gemeinschaftsgebiet ansässigen Unternehmers (§ 13b Absatz 1 UStG)", 5, { heading: D }),
  u(32, "BASE_TAX", 84, 85, "Andere Leistungen (§ 13b Absatz 2 Nummer 1, 2, 4 bis 12 UStG)", 5, { heading: D }),
  u(34, "BASE", 60, null, "Steuerpflichtige Umsätze des leistenden Unternehmers, für die der Leistungsempfänger die Steuer nach § 13b Absatz 5 UStG schuldet", 5, { heading: E }),
  u(35, "BASE", 21, null, "Nicht steuerbare sonstige Leistungen gemäß § 18b Satz 1 Nummer 2 UStG", 5, { heading: E }),
  u(36, "BASE", 45, null, "Übrige nicht steuerbare Umsätze (Leistungsort nicht im Inland)", 5, { heading: E }),
  u(37, "COMPUTED", null, null, "Umsatzsteuer (Summe der Zeilen 13 bis 18 und 25 bis 32)", 5, {
    rule: { op: "SUM_TAX_OF_LINES", lines: [...range(13, 18), ...range(25, 32)] },
  }),
  u(38, "INPUT", 66, null, "Vorsteuerbeträge aus Rechnungen von anderen Unternehmern (§ 15 Absatz 1 Satz 1 Nummer 1 UStG), aus Leistungen im Sinne des § 27 Absatz 40a UStG und aus innergemeinschaftlichen Dreiecksgeschäften (§ 25b Absatz 5 UStG)", 5, { heading: F }),
  u(39, "INPUT", 61, null, "Vorsteuerbeträge aus dem innergemeinschaftlichen Erwerb von Gegenständen (§ 15 Absatz 1 Satz 1 Nummer 3 UStG)", 5, { heading: F }),
  u(40, "INPUT", 62, null, "Entstandene Einfuhrumsatzsteuer (§ 15 Absatz 1 Satz 1 Nummer 2 UStG)", 5, { heading: F }),
  u(41, "INPUT", 67, null, "Vorsteuerbeträge aus Leistungen im Sinne des § 13b UStG (§ 15 Absatz 1 Satz 1 Nummer 4 UStG)", 5, { heading: F }),
  u(45, "COMPUTED", null, null, "Verbleibender Betrag (Zeile 37 abzüglich der Zeilen 38 bis 44)", 6, {
    rule: { op: "LINE_MINUS_LINES", from: 37, minus: range(38, 44) },
  }),
  u(48, "COMPUTED", null, null, "Umsatzsteuer-Vorauszahlung/Überschuss (Summe der Zeilen 45 bis 47)", 6, {
    heading: H,
    rule: { op: "SUM_OF_LINES", lines: range(45, 47) },
  }),
  u(49, "COMPUTED", 39, null, "Abzug der festgesetzten Sondervorauszahlung für Dauerfristverlängerung (in der Regel nur in der letzten Voranmeldung des Besteuerungszeitraums auszufüllen)", 6, {
    heading: H,
    rule: { op: "DEDUCT_SPECIAL_PREPAYMENT" },
  }),
  u(50, "COMPUTED", 83, null, "Verbleibende Umsatzsteuer-Vorauszahlung Verbleibender Überschuss – bitte dem Betrag ein Minus voranstellen - (Bitte in jedem Fall ausfüllen)", 6, {
    heading: H,
    rule: { op: "LINE_MINUS_LINES", from: 48, minus: [49] },
  }),
];

/** USt 1 H 2026, Abschnitt II (Berechnung und Anmeldung der Sondervorauszahlung; Beträge in Euro). */
export const USTVA_PREPAYMENT_LINES_2026: readonly UstvaFormLine[] = [
  u(8, "COMPUTED", null, null, "1. Summe der verbleibenden Umsatzsteuer-Vorauszahlungen zuzüglich der zu berücksichtigenden Sondervorauszahlung für das Kalenderjahr 2025", 7, {
    rule: { op: "PRIOR_YEAR_KZ83_PLUS_KZ39" },
  }),
  u(9, "COMPUTED", 38, null, "2. Davon 1/11 = Sondervorauszahlung 2026", 7, {
    rule: { op: "ONE_ELEVENTH_OF_LINE", from: 8, negativeToZero: true },
    note: "Rundung des Elftels amtlich nicht belegt (Vordruck: Betrag in Euro), siehe forms/sources.ts ROUNDING",
  }),
];

/**
 * „Berichtigte Anmeldung“ (Kz 10, „1 = Ja“): USt 1 A 2026 Zeile 10 (PDF-Seite 4) und USt 1 H 2026 Zeile 7 (PDF-Seite 7),
 * gegen `pdftotext -layout` der Quelle FORM_SOURCES.USTVA_2026 geprüft (SHA-256 wie dort). Eingetragen nur in einer
 * Berichtigung einer bereits als übermittelt markierten Meldung.
 */
export const USTVA_CORRECTION_LINE_2026: UstvaMarkLine = { line: 10, kz: 10, text: "Berichtigte Anmeldung", value: 1, verified: true, source: "USTVA_2026", page: 4 };
export const USTVA_PREPAYMENT_CORRECTION_LINE_2026: UstvaMarkLine = { line: 7, kz: 10, text: "Berichtigte Anmeldung", value: 1, verified: true, source: "USTVA_2026", page: 7 };

export const USTVA_2026 = {
  formYear: 2026,
  source: "USTVA_2026",
  /** Anleitung USt 1 E: Bemessungsgrundlagen in vollen Euro, Steuer- und Vorsteuerbeträge mit Cent. */
  amounts: { base: "WHOLE_EURO", tax: "CENT", verified: true },
  lines: USTVA_LINES_2026,
  prepaymentLines: USTVA_PREPAYMENT_LINES_2026,
} as const;

const BY_KZ = new Map<number, UstvaFormLine>();
for (const l of USTVA_LINES_2026) {
  if (l.kz !== null) BY_KZ.set(l.kz, l);
  if (l.taxKz !== null) BY_KZ.set(l.taxKz, l);
}

/** Zeile der USt 1 A 2026 zu einer Kennzahl (Bemessungsgrundlage oder Steuer), sonst null. */
export function ustvaLineByKz(kz: number): UstvaFormLine | null {
  return BY_KZ.get(kz) ?? null;
}
