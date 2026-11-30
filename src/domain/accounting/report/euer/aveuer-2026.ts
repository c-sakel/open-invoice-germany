/**
 * Anlage AVEÜR 2026 (Anlageverzeichnis zur Anlage EÜR): Zeilen, die das Anlagenverzeichnis befüllt (rein).
 *
 * Prüfnotiz: Quelle FORM_SOURCES.ANLAGE_EUER_2026 (BMF 01.09.2026, Vordruck „August 2026“), abgerufen 2026-11-30, SHA-256
 * geprüft. Jede Zeile (Nummer, Kennzahl, Text) gegen `pdftotext -layout` geprüft: Vordruck Seite 2 = PDF-Seite 8
 * (Zeilen 34–46), Seite 3 = PDF-Seite 9 (Zeilen 48–78), Seite 4 = PDF-Seite 10 (Zeilen 79–82). Texte wörtlich ohne
 * Rechenzeichen (+, −, =) der Betragsspalte. Grundstücke, Gebäude, Arbeitszimmer, Finanzanlagen und Umlaufvermögen sind
 * nicht Teil des Anlagenverzeichnisses der Anwendung; Zeile 47 (Elektrofahrzeug ja/nein) ist eine Angabe, kein Betrag.
 * Zeilen „Summe Abgänge (zu erfassen in Zeile 39 der Anlage EÜR)“ tragen euerLine 39.
 */
import type { AveuerFormLine, AveuerGroup, AveuerLineKind } from "../forms/types";

function l(
  line: number,
  kz: number,
  text: string,
  kind: AveuerLineKind,
  page: number,
  extra: { group?: AveuerGroup; poolYear?: number; euerLine?: number } = {},
): AveuerFormLine {
  return { line, kz, text, kind, ...extra, verified: true, source: "ANLAGE_EUER_2026", page };
}

const COST = "Summe Anschaffungs-/Herstellungskosten/Einlagewerte";
const BV_START = "Summe Buchwerte zu Beginn des Gewinnermittlungszeitraums";
const ADDITIONS = "Summe Zugänge";
const SPECIAL = "Summe Sonderabschreibungen nach § 7g Abs. 5 und 6 EStG";
const AFA = "Summe AfA";
const DISPOSALS = "Summe Abgänge (zu erfassen in Zeile 39 der Anlage EÜR)";
const BV_END = "Summe Buchwerte am Ende des Gewinnermittlungszeitraums";

function movableGroup(group: AveuerGroup, first: number, kzBase: number, page: number): AveuerFormLine[] {
  return [
    l(first, kzBase, COST, "COST", page, { group }),
    l(first + 1, kzBase + 1, BV_START, "BOOK_VALUE_START", page, { group }),
    l(first + 2, kzBase + 2, ADDITIONS, "ADDITIONS", page, { group }),
    l(first + 3, kzBase + 3, SPECIAL, "SPECIAL_DEPRECIATION", page, { group }),
    l(first + 4, kzBase + 4, AFA, "DEPRECIATION", page, { group }),
    l(first + 5, kzBase + 5, DISPOSALS, "DISPOSALS", page, { group, euerLine: 39 }),
    l(first + 6, kzBase + 6, BV_END, "BOOK_VALUE_END", page, { group }),
  ];
}

function olderPool(poolYear: number, first: number, kzBase: number, page: number, withEnd: boolean): AveuerFormLine[] {
  const rows = [
    l(first, kzBase, "Anschaffungs-/Herstellungskosten/Einlagewert", "POOL_COST", page, { poolYear }),
    l(first + 1, kzBase + 1, "Buchwert zu Beginn des Gewinnermittlungszeitraums", "POOL_BOOK_VALUE_START", page, { poolYear }),
    l(first + 2, kzBase + 4, "Auflösungsbetrag", "POOL_RELEASE", page, { poolYear }),
  ];
  if (withEnd) rows.push(l(first + 3, kzBase + 6, "Buchwert am Ende des Gewinnermittlungszeitraums", "POOL_BOOK_VALUE_END", page, { poolYear }));
  return rows;
}

export const AVEUER_LINES_2026: readonly AveuerFormLine[] = [
  // Immaterielle Wirtschaftsgüter (z. B. erworbene Firmen-, Geschäfts- oder Praxiswerte)
  l(34, 320, COST, "COST", 8, { group: "INTANGIBLE" }),
  l(35, 321, BV_START, "BOOK_VALUE_START", 8, { group: "INTANGIBLE" }),
  l(36, 322, ADDITIONS, "ADDITIONS", 8, { group: "INTANGIBLE" }),
  l(37, 324, "Summe AfA (Übertrag in Zeile 33 der Anlage EÜR)", "DEPRECIATION", 8, { group: "INTANGIBLE", euerLine: 33 }),
  l(38, 325, DISPOSALS, "DISPOSALS", 8, { group: "INTANGIBLE", euerLine: 39 }),
  l(39, 326, BV_END, "BOOK_VALUE_END", 8, { group: "INTANGIBLE" }),
  // Bewegliche Wirtschaftsgüter (ohne geringwertige Wirtschaftsgüter): Kfz, Büroausstattung, Andere
  ...movableGroup("VEHICLE", 40, 400, 8),
  ...movableGroup("OFFICE", 48, 410, 9),
  ...movableGroup("OTHER", 55, 420, 9),
  l(63, 490, "Summe AfA aller beweglichen Wirtschaftsgüter (Summe der Zeilen 44, 52 und 59; Übertrag in Zeile 34 der Anlage EÜR)", "TOTAL_DEPRECIATION_MOVABLE", 9, { euerLine: 34 }),
  // Sammelposten aus 2026
  l(64, 432, "Bildung", "POOL_FORMATION", 9, { poolYear: 2026 }),
  l(65, 434, "Auflösungsbetrag", "POOL_RELEASE", 9, { poolYear: 2026 }),
  l(66, 436, "Buchwert am Ende des Gewinnermittlungszeitraums", "POOL_BOOK_VALUE_END", 9, { poolYear: 2026 }),
  // Sammelposten aus 2025 bis 2022
  ...olderPool(2025, 67, 440, 9, true),
  ...olderPool(2024, 71, 450, 9, true),
  ...olderPool(2023, 75, 460, 9, true),
  ...olderPool(2022, 79, 470, 10, false),
  l(82, 499, "Summe Auflösungsbeträge (Summe der Zeilen 65, 69, 73, 77, 81; Übertrag in Zeile 38 der Anlage EÜR)", "TOTAL_POOL_RELEASE", 10, { euerLine: 38 }),
];

/** Abschnittsüberschriften je Anlagengruppe (Vordruck 2026, wörtlich). */
export const AVEUER_GROUP_TITLES_2026: Readonly<Record<AveuerGroup, string>> = {
  INTANGIBLE: "Immaterielle Wirtschaftsgüter (z. B. erworbene Firmen-, Geschäfts- oder Praxiswerte)",
  VEHICLE: "Kfz",
  OFFICE: "Büroausstattung",
  OTHER: "Andere",
};

export function aveuerLine2026(group: AveuerGroup, kind: AveuerLineKind): AveuerFormLine | null {
  return AVEUER_LINES_2026.find((x) => x.group === group && x.kind === kind) ?? null;
}

export function aveuerPoolLine2026(poolYear: number, kind: AveuerLineKind): AveuerFormLine | null {
  return AVEUER_LINES_2026.find((x) => x.poolYear === poolYear && x.kind === kind) ?? null;
}
