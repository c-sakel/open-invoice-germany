/**
 * Anlage EÜR 2026: Zeilen und Kennzahlen, die die Auswertung befüllt, und die Zuordnung EÜR-Schlüssel → Zeile (rein).
 *
 * Prüfnotiz: Quelle FORM_SOURCES.ANLAGE_EUER_2026 (BMF 01.09.2026, Vordruck „August 2026“, Anleitung Version 2.5.1.1),
 * abgerufen 2026-11-30, SHA-256 geprüft. Jede Zeile (Nummer, Kennzahl, Text) gegen `pdftotext -layout` geprüft: Vordruck
 * Seite 1 = PDF-Seite 3 (Zeilen 12–21), Seite 2 = PDF-Seite 4 (Zeilen 29–61), Seite 3 = PDF-Seite 5 (Zeilen 63–71),
 * Seite 4 = PDF-Seite 6 (Zeilen 107/108). Texte wörtlich, Zeilenumbrüche und Silbentrennung des Vordrucks entfernt.
 * Ausnahme Zeile 72 (privates Fahrzeug, 2026-12-31): nur nach der Anleitung, daher `verified: false`.
 * Begründungen der Zuordnung aus der Anleitung zur Anlage EÜR 2026 (PDF-Seiten 15–22).
 *
 * Zuordnung: der EÜR-Schlüssel der Journalzeile bestimmt die Zeile; verfeinert nur über Snapshots der Journalzeile
 * (Steuerschlüssel, Kategorie, Kontoart, Saldoseite). Nicht eindeutig → AMBIGUOUS (Klärposten), nie eine Standardzeile.
 */
import type { LedgerKind } from "@/schemas/accounting";
import { EUER_KEYS, type EuerKey } from "../../chart/euer-keys";
import { taxCodeByValue, type TaxCodeValue } from "../../tax-code/codes";
import type { EuerColumn, EuerFormLine } from "../forms/types";

/** Begründung für Zuordnungen ohne wörtliche Deckung in Vordruck oder Anleitung (Präfix, gefolgt von „: <Grund>“). */
export const CLASSIFICATION_BASIS = "Klassifikation, durch die Kanzlei zu bestätigen";

function line(
  n: number,
  kz: Partial<Record<EuerColumn, number>>,
  text: string,
  section: EuerFormLine["section"],
  page: number,
): EuerFormLine {
  return { line: n, kz, text, section, verified: true, source: "ANLAGE_EUER_2026", page };
}

export const EUER_LINES_2026: readonly EuerFormLine[] = [
  line(12, { ABZ: 111 }, "Betriebseinnahmen als umsatzsteuerlicher Kleinunternehmer (nach § 19 Abs. 1 UStG) ohne Beträge laut Zeilen 18 bis 22", "BE", 3),
  line(15, { ABZ: 112 }, "Umsatzsteuerpflichtige Betriebseinnahmen (ohne solche zum ermäßigten Steuersatz von 0 %)", "BE", 3),
  line(16, { ABZ: 103 }, "Betriebseinnahmen, die umsatzsteuerfrei (§ 4 UStG) oder nicht umsatzsteuerbar sind oder nach § 12 Abs. 3 UStG dem ermäßigten Steuersatz von 0 % unterliegen oder für die der Leistungsempfänger die Umsatzsteuer nach § 13b UStG schuldet", "BE", 3),
  line(17, { ABZ: 140 }, "Vereinnahmte Umsatzsteuer sowie Umsatzsteuer auf unentgeltliche Wertabgaben", "BE", 3),
  line(18, { ABZ: 141 }, "Vom Finanzamt erstattete und ggf. verrechnete Umsatzsteuer (Die Regelung zum 10-Tageszeitraum - § 11 Abs. 1 Satz 2 EStG - ist zu beachten.)", "BE", 3),
  line(19, { ABZ: 102 }, "Veräußerung oder Entnahme von Anlagevermögen", "BE", 3),
  line(20, { ABZ: 106 }, "Private Kfz-Nutzung", "BE", 3),
  line(21, { ABZ: 108 }, "Sonstige Sach-, Nutzungs- und Leistungsentnahmen", "BE", 3),
  line(29, { ABZ: 100 }, "Waren, Rohstoffe und Hilfsstoffe einschließlich der Nebenkosten", "BA", 4),
  line(30, { ABZ: 110 }, "Bezogene Fremdleistungen", "BA", 4),
  line(33, { ABZ: 131 }, "AfA auf immaterielle Wirtschaftsgüter (Übertrag aus Zeile 37 der Anlage AVEÜR)", "BA", 4),
  line(34, { ABZ: 130 }, "AfA auf bewegliche Wirtschaftsgüter (Übertrag aus Zeile 63 der Anlage AVEÜR)", "BA", 4),
  line(37, { ABZ: 132 }, "Aufwendungen für geringwertige Wirtschaftsgüter nach § 6 Abs. 2 EStG", "BA", 4),
  line(38, { ABZ: 137 }, "Auflösung Sammelposten nach § 6 Abs. 2a EStG (Übertrag aus Zeile 82 der Anlage AVEÜR)", "BA", 4),
  line(39, { ABZ: 135 }, "Restbuchwerte der ausgeschiedenen Anlagegüter (Übertrag der Summe der Beträge aus Zeilen 7, 14, 20, 26, 32, 38, 45, 53, 60, 86, 91 der Anlage AVEÜR)", "BA", 4),
  line(40, { ABZ: 150 }, "Miete/Pacht für Geschäftsräume und betrieblich genutzte Grundstücke", "BA", 4),
  line(42, { ABZ: 151 }, "Sonstige Aufwendungen für betrieblich genutzte Grundstücke (ohne Schuldzinsen und AfA)", "BA", 4),
  line(44, { ABZ: 280 }, "Aufwendungen für Telekommunikation (z. B. Telefon, Internet)", "BA", 4),
  line(45, { ABZ: 221 }, "Übernachtungs- und Reisenebenkosten bei Geschäftsreisen des Steuerpflichtigen", "BA", 4),
  line(46, { ABZ: 281 }, "Fortbildungskosten (ohne Reisekosten)", "BA", 4),
  line(47, { ABZ: 194 }, "Kosten für Rechts- und Steuerberatung, Buchführung", "BA", 4),
  line(48, { ABZ: 222 }, "Miete/Leasing für bewegliche Wirtschaftsgüter (ohne Kfz)", "BA", 4),
  line(49, { ABZ: 225 }, "Erhaltungsaufwendungen (z. B. Instandhaltung, Wartung, Reparatur; ohne solche für Gebäude und Kfz)", "BA", 4),
  line(50, { ABZ: 223 }, "Beiträge, Gebühren, Abgaben und Versicherungen (ohne solche für Gebäude und Kfz)", "BA", 4),
  line(51, { ABZ: 228 }, "Laufende EDV-Kosten (z. B. Beratung, Wartung, Reparatur)", "BA", 4),
  line(52, { ABZ: 229 }, "Arbeitsmittel (z. B. Bürobedarf, Porto, Fachliteratur)", "BA", 4),
  line(55, { ABZ: 224 }, "Werbekosten (z. B. Inserate, Werbespots, Plakate)", "BA", 4),
  line(57, { ABZ: 234 }, "Übrige Schuldzinsen", "BA", 4),
  line(58, { ABZ: 185 }, "Gezahlte und nach § 15 UStG abziehbare Vorsteuerbeträge", "BA", 4),
  line(59, { ABZ: 186 }, "An das Finanzamt gezahlte und ggf. verrechnete Umsatzsteuer (Die Regelung zum 10-Tageszeitraum - § 11 Abs. 2 Satz 2 EStG - ist zu beachten.)", "BA", 4),
  line(61, { ABZ: 183 }, "Übrige unbeschränkt abziehbare Betriebsausgaben (auch zurückgezahlte Hilfen/Zuschüsse aufgrund der Corona-Pandemie)", "BA", 4),
  line(63, { NICHT_ABZ: 164, ABZ: 174 }, "Geschenke", "BA_BESCHRAENKT", 5),
  line(64, { NICHT_ABZ: 165, ABZ: 175 }, "Bewirtungsaufwendungen", "BA_BESCHRAENKT", 5),
  line(65, { ABZ: 171 }, "Verpflegungsmehraufwendungen", "BA_BESCHRAENKT", 5),
  line(68, { NICHT_ABZ: 168, ABZ: 177 }, "Sonstige beschränkt abziehbare Betriebsausgaben", "BA_BESCHRAENKT", 5),
  line(69, { ABZ: 144 }, "Leasingkosten", "BA", 5),
  line(70, { ABZ: 145 }, "Steuern, Versicherungen und Maut", "BA", 5),
  line(71, { ABZ: 146 }, "Sonstige tatsächliche Fahrtkosten ohne AfA und Zinsen (z. B. Reparaturen, Wartungen, Treibstoff, Kosten für Flugstrecken, Kosten für öffentliche Verkehrsmittel)", "BA", 5),
  // Zeile aus der ELSTER-Anleitung zu Zeile 72; Kennzahl und Wortlaut nicht am Vordruck selbst geprüft.
  { ...line(72, { ABZ: 147 }, "Fahrtkosten für nicht zum Betriebsvermögen gehörende Fahrzeuge (Nutzungseinlage)", "BA", 5), verified: false, page: null },
  line(107, { ABZ: 122 }, "Entnahmen einschließlich Sach-, Leistungs- und Nutzungsentnahmen", "ENTNAHME_EINLAGE", 6),
  line(108, { ABZ: 123 }, "Einlagen einschließlich Sach-, Leistungs- und Nutzungseinlagen", "ENTNAHME_EINLAGE", 6),
];

const BY_LINE = new Map<number, EuerFormLine>(EUER_LINES_2026.map((l) => [l.line, l]));

export function euerLine2026(n: number): EuerFormLine | null {
  return BY_LINE.get(n) ?? null;
}

/** Zeilen der Entnahmen und Einlagen (Einzelunternehmen, § 4 Abs. 4a EStG). */
export const EUER_PRIVATE_LINES_2026 = { WITHDRAWAL: 107, DEPOSIT: 108 } as const;

export interface EuerLineInput {
  /** Snapshot der Journalzeile (Text, nicht geprüft). */
  euerKey: string | null;
  taxCode: string | null;
  categoryKey: string | null;
  accountKind: LedgerKind;
  /** Saldoseite der (zusammengefassten) Wirkung: D = Soll, C = Haben. */
  side: "D" | "C";
  /**
   * Umsatzsteuerlicher Kleinunternehmer (§ 19 Abs. 1 UStG) im Berichtsjahr. Dann gehören Betriebseinnahmen ohne
   * Umsatzsteuer in Zeile 12 statt 15/16; regelbesteuerte Umsätze (Steuersatz > 0) bleiben in 15 bis 17.
   */
  smallBusiness: boolean;
}

export type EuerLineResolution =
  | { status: "LINE"; line: number; column: EuerColumn; kz: number; basis: string }
  | { status: "AMBIGUOUS"; euerKey: EuerKey; reason: string }
  | { status: "NEUTRAL"; reason: string }
  | { status: "KEY_MISSING"; euerKey: string | null };

function anleitung(n: number): string {
  return `Anleitung zur Anlage EÜR 2026, Zeile ${n}`;
}
function vordruck(n: number): string {
  return `Vordruck Anlage EÜR 2026, Zeile ${n}`;
}
function classification(reason: string): string {
  return `${CLASSIFICATION_BASIS}: ${reason}`;
}

function at(n: number, basis: string, column: EuerColumn = "ABZ"): EuerLineResolution {
  const l = BY_LINE.get(n);
  const kz = l?.kz[column];
  // Programmierfehler in dieser Datei, nie Eingabefehler: der Test deckt jede Zuordnung ab.
  if (kz === undefined) throw new Error(`Anlage EÜR 2026: Zeile ${n} Spalte ${column} fehlt`);
  return { status: "LINE", line: n, column, kz, basis };
}

function ambiguous(euerKey: EuerKey, reason: string): EuerLineResolution {
  return { status: "AMBIGUOUS", euerKey, reason };
}

function isEuerKey(value: string): value is EuerKey {
  return Object.prototype.hasOwnProperty.call(EUER_KEYS, value);
}

/**
 * Steuerschlüssel mit gleichzeitig gebuchter Steuer und Vorsteuer (§ 13b, ig. Erwerb). Weder Zeile 17 noch 58:
 * Anleitung Zeile 58 (PDF-S. 20): „In Eingangsrechnungen aus innergemeinschaftlichen Erwerben und aus Leistungen im Sinne
 * des § 13b UStG sind keine Vorsteuerbeträge enthalten.“ Anleitung Zeile 17 (PDF-S. 16) erfasst nur die vereinnahmte
 * Umsatzsteuer auf Betriebseinnahmen der Zeilen 15 und 19 sowie die Umsatzsteuer auf Wertabgaben der Zeilen 19 bis 21.
 * Steuer und Vorsteuer heben sich auf; gezahlt wird nur über die Voranmeldung (Zeile 59).
 */
const SELF_ASSESSED: ReadonlySet<TaxCodeValue> = new Set<TaxCodeValue>(["RC13B_EU", "RC13B_OTHER", "IGE19", "IGE7"]);
const SELF_ASSESSED_REASON = "§ 13b/ig. Erwerb: kein Zu- oder Abfluss (Anleitung zur Anlage EÜR 2026, Zeilen 17 und 58)";

/**
 * Einnahme nach Steuersatz: steuerpflichtig (> 0) → 15, sonst 16; Kleinunternehmer ohne Umsatzsteuer → 12
 * (Anleitung Zeile 12, PDF-S. 15: „vollständigen Betriebseinnahmen (ohne Beträge aus Zeilen 18 bis 22)“; Zeile 18, PDF-S. 16:
 * Nebenleistungen „bei Kleinunternehmern in den Zeilen 12 und 13“; regelbesteuerte Umsätze „in den Zeilen 15 bis 17“).
 * Unbekannter oder Eingangs-Steuerschlüssel → null.
 */
function incomeByRate(taxCode: string | null, smallBusiness: boolean): EuerLineResolution | null {
  if (taxCode === null) return smallBusiness ? at(12, anleitung(12)) : at(16, anleitung(16));
  const code = taxCodeByValue(taxCode);
  if (code === null || code.side !== "OUT") return null;
  if (code.rateBasisPoints > 0) return at(15, anleitung(15));
  if (smallBusiness || code.code === "UST0_KU") return at(12, anleitung(12));
  return at(16, anleitung(16));
}

/**
 * Zeile und Spalte der Anlage EÜR 2026 für eine Wirkung. Unbekannter oder fehlender Schlüssel an einem Erfolgs- oder
 * Steuerkonto → KEY_MISSING; unbekannter Schlüsseltext an jedem Konto → KEY_MISSING; fehlender Schlüssel an anderen Konten
 * → NEUTRAL, außer erhaltenen Anzahlungen (Verbindlichkeit mit Ausgangs-Steuerschlüssel), die nach Steuersatz als
 * Betriebseinnahme zählen.
 */
export function resolveEuerLine(input: EuerLineInput): EuerLineResolution {
  const { euerKey, taxCode, categoryKey, accountKind, side, smallBusiness } = input;
  if (euerKey === null || !isEuerKey(euerKey)) {
    if (accountKind === "REVENUE" || accountKind === "EXPENSE" || accountKind === "TAX") return { status: "KEY_MISSING", euerKey };
    if (euerKey !== null) return { status: "KEY_MISSING", euerKey };
    if (accountKind === "LIABILITY" && taxCode !== null) {
      const byRate = incomeByRate(taxCode, smallBusiness);
      if (byRate !== null) return byRate;
    }
    return { status: "NEUTRAL", reason: "Konto ohne EÜR-Schlüssel und ohne Erfolgswirkung" };
  }
  const code = taxCode === null ? null : taxCodeByValue(taxCode);
  // Kleinunternehmer: die nicht abziehbare Steuer nach § 13b/ig. Erwerb steht als Steuerzeile (ohne Kategorie) auf dem
  // Aufwandskonto. Auch sie fliesst erst mit der Zahlung an das Finanzamt ab (Zeile 59), sonst zählte sie doppelt.
  if (accountKind === "EXPENSE" && categoryKey === null && code !== null && SELF_ASSESSED.has(code.code)) return { status: "NEUTRAL", reason: SELF_ASSESSED_REASON };

  switch (euerKey) {
    case "BE_UMSATZ_STPFL":
      // Regelbesteuert: bekannter Ausgangsschlüssel nach Steuersatz (0 % → Zeile 16), ohne bzw. mit anderem Schlüssel Zeile 15.
      if (!smallBusiness) return (taxCode === null ? null : incomeByRate(taxCode, false)) ?? at(15, anleitung(15));
      return incomeByRate(taxCode, smallBusiness) ?? ambiguous(euerKey, "Kleinunternehmer mit unbekanntem Steuerschlüssel: Zeile 12 oder 15 nicht bestimmbar");
    case "BE_UMSATZ_STFREI":
      return smallBusiness || code?.code === "UST0_KU" ? at(12, anleitung(12)) : at(16, anleitung(16));
    case "BE_UST_VEREINNAHMT":
      if (code !== null && SELF_ASSESSED.has(code.code)) return { status: "NEUTRAL", reason: SELF_ASSESSED_REASON };
      return at(17, anleitung(17));
    case "BE_SONSTIGE":
    case "BE_ZINSEN":
      return incomeByRate(taxCode, smallBusiness) ?? ambiguous(euerKey, "Steuerschlüssel unbekannt, Zeile 12, 15 oder 16 nicht bestimmbar");
    case "BE_ENTNAHME_KFZ":
      return at(20, anleitung(20));
    case "BE_ENTNAHME_SONST":
      return at(21, anleitung(21));
    case "BE_ANLAGE_ABGANG":
      return at(19, anleitung(19));
    case "BA_WARE":
      return at(29, vordruck(29));
    case "BA_FREMDLEISTUNG":
      return at(30, anleitung(30));
    case "BA_PROVISION":
      // Anleitung Zeile 30 (PDF-S. 17): „(z. B. Fremdleistungen, Provisionen sowie Kosten für freie Mitarbeiter)“.
      return at(30, anleitung(30));
    case "BA_RAUM":
      if (categoryKey === "MIETE") return at(40, vordruck(40));
      if (categoryKey === "STROM_GAS_WASSER" || categoryKey === "REINIGUNG") {
        return at(42, classification("Nebenkosten betrieblich genutzter Räume als sonstige Grundstücksaufwendungen"));
      }
      return ambiguous(euerKey, "Raumkosten ohne Kategorie Miete, Strom/Gas/Wasser oder Reinigung: Zeile 40 oder 42 nicht bestimmbar");
    case "BA_TELEKOM":
      return at(44, vordruck(44));
    case "BA_BUERO":
      return at(52, vordruck(52));
    case "BA_FORTBILDUNG":
      return at(46, vordruck(46));
    case "BA_BERATUNG":
      return at(47, vordruck(47));
    case "BA_VERSICHERUNG":
    case "BA_BEITRAEGE":
      return at(50, vordruck(50));
    case "BA_STEUERN":
      return at(50, classification("betriebliche Steuern als Abgaben"));
    case "BA_KFZ":
      if (categoryKey === "KFZ_LEASING") return at(69, vordruck(69));
      if (categoryKey === "KFZ_STEUER" || categoryKey === "KFZ_VERSICHERUNG") return at(70, vordruck(70));
      if (categoryKey === "KFZ_BETRIEB" || categoryKey === "KFZ_REPARATUR") return at(71, vordruck(71));
      // Anleitung Zeile 72: betrieblich genutzte Privatfahrzeuge, 0,30 € je vollem km.
      if (categoryKey === "KFZ_PRIVATFAHRZEUG") return at(72, anleitung(72));
      return ambiguous(euerKey, "Kfz-Kosten ohne eindeutige Kategorie: Zeile 69, 70, 71 oder 72 nicht bestimmbar");
    case "BA_WERBUNG":
      return at(55, vordruck(55));
    case "BA_GESCHENKE_ABZ":
      return at(63, anleitung(63), "ABZ");
    case "BA_GESCHENKE_NICHT_ABZ":
      return at(63, anleitung(63), "NICHT_ABZ");
    case "BA_BEWIRTUNG_ABZ":
      return at(64, anleitung(64), "ABZ");
    case "BA_BEWIRTUNG_NICHT_ABZ":
      return at(64, anleitung(64), "NICHT_ABZ");
    case "BA_REISE":
      if (categoryKey === "UEBERNACHTUNG") return at(45, anleitung(45));
      // Anleitung Zeile 45: „Fahrtkosten in den Zeilen 69 ff.“; Vordruck Zeile 71 nennt Kosten für öffentliche Verkehrsmittel.
      if (categoryKey === "FAHRTKOSTEN") return at(71, vordruck(71));
      if (categoryKey === "VERPFLEGUNGSMEHRAUFWAND") return at(65, anleitung(65));
      return ambiguous(euerKey, "Reisekosten ohne Kategorie Übernachtung, Fahrtkosten oder Verpflegung: Zeile 45, 65 oder 71 nicht bestimmbar");
    case "BA_SOFTWARE":
      return at(51, classification("Software, Lizenzen und Wartung als laufende EDV-Kosten"));
    case "BA_LEASING":
      return at(48, vordruck(48));
    case "BA_GWG":
      return at(37, anleitung(37));
    case "BA_AFA_IMMATERIELL":
      return at(33, vordruck(33));
    case "BA_AFA_BEWEGLICH":
      return at(34, vordruck(34));
    case "BA_SAMMELPOSTEN":
      return at(38, anleitung(38));
    case "BA_RESTBUCHWERT":
      return at(39, anleitung(39));
    case "BA_BANK":
      return at(61, classification("Nebenkosten des Geldverkehrs als übrige Betriebsausgaben"));
    case "BA_SONSTIGE":
      return at(61, classification("sonstige Betriebsausgaben als übrige Betriebsausgaben"));
    case "BA_ZINSEN":
      // Anleitung Zeilen 56 und 57 (PDF-S. 19): „Die übrigen Schuldzinsen sind in Zeile 57 einzutragen.“ Zeile 56 gilt nur für
      // gesondert aufgenommene Darlehen zur Finanzierung von Anlagevermögen (nicht abgebildet).
      return at(57, anleitung(57));
    case "BA_GEWERBESTEUER":
      // Anleitung Zeile 68 (PDF-S. 22): Gewerbesteuer und Nebenleistungen in der Spalte „nicht abziehbar“.
      return at(68, anleitung(68), "NICHT_ABZ");
    case "BA_VORSTEUER":
      if (code !== null && SELF_ASSESSED.has(code.code)) return { status: "NEUTRAL", reason: SELF_ASSESSED_REASON };
      return at(58, anleitung(58));
    case "BA_UST_ZAHLUNG":
      return side === "C" ? at(18, anleitung(18)) : at(59, anleitung(59));
    case "NEUTRAL_PRIVAT":
    case "NEUTRAL_GELD":
    case "NEUTRAL_ANLAGE":
      return { status: "NEUTRAL", reason: EUER_KEYS[euerKey] };
  }
}
