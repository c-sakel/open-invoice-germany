/**
 * Typen der Formulartabellen je Formularjahr (Anlage EÜR, Anlage AVEÜR, USt-Voranmeldung). Rein, ohne Datenbank.
 * verified = Zeile, Kennzahl und Text sind gegen den amtlichen Vordruck (PDF-Text) geprüft; page = PDF-Seite der Quelle.
 */
import type { FormSourceId } from "./sources";

/** Spalte einer Zeile der Anlage EÜR. Einspaltige Zeilen führen ihren Wert in ABZ (Hauptspalte). */
export type EuerColumn = "ABZ" | "NICHT_ABZ";

export interface EuerFormLine {
  line: number;
  /** Kennzahl je Spalte; einspaltige Zeilen nur ABZ. */
  kz: Partial<Record<EuerColumn, number>>;
  text: string;
  section: "BE" | "BA" | "BA_BESCHRAENKT" | "ENTNAHME_EINLAGE";
  verified: boolean;
  source: FormSourceId;
  /** Seite im amtlichen PDF; null = nicht am Vordruck geprüft. */
  page: number | null;
}

export type AveuerGroup = "INTANGIBLE" | "VEHICLE" | "OFFICE" | "OTHER";

export type AveuerLineKind =
  | "COST"
  | "BOOK_VALUE_START"
  | "ADDITIONS"
  | "SPECIAL_DEPRECIATION"
  | "DEPRECIATION"
  | "DISPOSALS"
  | "BOOK_VALUE_END"
  | "TOTAL_DEPRECIATION_MOVABLE"
  | "POOL_FORMATION"
  | "POOL_COST"
  | "POOL_BOOK_VALUE_START"
  | "POOL_RELEASE"
  | "POOL_BOOK_VALUE_END"
  | "TOTAL_POOL_RELEASE";

export interface AveuerFormLine {
  line: number;
  kz: number;
  text: string;
  kind: AveuerLineKind;
  /** Gruppe des Anlagenverzeichnisses (nur Gruppenzeilen). */
  group?: AveuerGroup;
  /** Jahr der Bildung des Sammelpostens (nur Sammelpostenzeilen). */
  poolYear?: number;
  /** Übertrag bzw. Erfassung in dieser Zeile der Anlage EÜR (laut Vordrucktext). */
  euerLine?: number;
  verified: boolean;
  source: FormSourceId;
  page: number;
}

/** BASE_TAX = Bemessungsgrundlage mit Steuer (taxKz null: Steuerspalte ohne eigene Kennzahl), BASE = nur Bemessungsgrundlage,
 * INPUT = Vorsteuerbetrag, COMPUTED = Rechenzeile. */
export type UstvaLineKind = "BASE_TAX" | "BASE" | "INPUT" | "COMPUTED";

export type UstvaRule =
  | { op: "SUM_TAX_OF_LINES"; lines: number[] }
  | { op: "LINE_MINUS_LINES"; from: number; minus: number[] }
  | { op: "SUM_OF_LINES"; lines: number[] }
  /** USt 1 A Zeile 49: festgesetzte Sondervorauszahlung (Kz 38 des Jahres), Abzug in der letzten Voranmeldung. */
  | { op: "DEDUCT_SPECIAL_PREPAYMENT" }
  /** USt 1 H Zeile 8: Summe der Kz 83 des Vorjahres zuzüglich der Kz 39 des Vorjahres. */
  | { op: "PRIOR_YEAR_KZ83_PLUS_KZ39" }
  /** USt 1 H Zeile 9: 1/11 der Zeile 8; ergibt Zeile 8 einen Überschuss, 0. */
  | { op: "ONE_ELEVENTH_OF_LINE"; from: number; negativeToZero: true };

export interface UstvaFormLine {
  line: number;
  kz: number | null;
  taxKz: number | null;
  kind: UstvaLineKind;
  /** Abschnittsüberschrift des Vordrucks, soweit die Zeile ohne sie nicht verständlich ist. */
  heading?: string;
  text: string;
  rule?: UstvaRule;
  note?: string;
  verified: boolean;
  source: FormSourceId;
  /** null: Seite unbekannt, weil das PDF des Vordrucks nicht vorlag. */
  page: number | null;
}

/** Ankreuz-/Kennzeichenzeile des Vordrucks (z. B. „Berichtigte Anmeldung“, Kz 10, Eintrag 1 = Ja). */
export interface UstvaMarkLine {
  line: number;
  kz: number;
  text: string;
  /** Einzutragender Wert (1 = Ja). */
  value: 1;
  verified: boolean;
  source: FormSourceId;
  /** null: Seite unbekannt, weil das PDF des Vordrucks nicht vorlag. */
  page: number | null;
}
