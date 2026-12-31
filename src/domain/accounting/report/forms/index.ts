/**
 * Register der Formulartabellen je Formularjahr (rein), getrennt nach Anlage EÜR samt AVEÜR und USt-Voranmeldung: das BMF
 * veröffentlicht die Vordrucke der Voranmeldung meist im Vorjahr, die Anlage EÜR erst im Lauf des Jahres. Ein neues
 * Formularjahr ist eine neue Datei je Formular nach dem Muster von 2026 plus ein Eintrag hier. Fehlt das Jahr, liefern
 * `euerForms` und `ustvaForms` null (Aufrufer: FORM_YEAR_MISSING, Bericht nur je EÜR-Schlüssel bzw. Kennzahl).
 */
import { AVEUER_LINES_2026 } from "../euer/aveuer-2026";
import { EUER_LINES_2026, EUER_PRIVATE_LINES_2026, euerLine2026, resolveEuerLine, type EuerLineInput, type EuerLineResolution } from "../euer/lines-2026";
import { USTVA_CORRECTION_LINE_2026, USTVA_LINES_2026, USTVA_PREPAYMENT_CORRECTION_LINE_2026, USTVA_PREPAYMENT_LINES_2026, ustvaLineByKz } from "../vat/ustva-2026";
import {
  USTVA_CORRECTION_LINE_2027,
  USTVA_LINES_2027,
  USTVA_PREPAYMENT_CORRECTION_LINE_2027,
  USTVA_PREPAYMENT_LINES_2027,
  USTVA_UNVERIFIED_NOTE_2027,
  ustvaLineByKz2027,
} from "../vat/ustva-2027";
import type { AveuerFormLine, EuerFormLine, UstvaFormLine, UstvaMarkLine } from "./types";

/** Anlage EÜR mit Anlage AVEÜR eines Formularjahres. */
export interface EuerFormSet {
  formYear: number;
  euer: {
    lines: readonly EuerFormLine[];
    line: (n: number) => EuerFormLine | null;
    privateLines: { WITHDRAWAL: number; DEPOSIT: number };
    resolve: (input: EuerLineInput) => EuerLineResolution;
  };
  aveuer: { lines: readonly AveuerFormLine[] };
}

/** USt-Voranmeldung (USt 1 A) und Sondervorauszahlung (USt 1 H) eines Formularjahres. */
export interface UstvaFormSet {
  formYear: number;
  /** Hinweis im Bericht, solange die Tabelle nicht am Original geprüft ist; null = geprüft. */
  unverifiedNote: string | null;
  ustva: {
    lines: readonly UstvaFormLine[];
    prepaymentLines: readonly UstvaFormLine[];
    lineByKz: (kz: number) => UstvaFormLine | null;
    /** „Berichtigte Anmeldung“ der Voranmeldung (USt 1 A) und der Sondervorauszahlung (USt 1 H). */
    correctionLine: UstvaMarkLine;
    prepaymentCorrectionLine: UstvaMarkLine;
  };
}

const EUER_REGISTRY = new Map<number, EuerFormSet>([
  [
    2026,
    {
      formYear: 2026,
      euer: { lines: EUER_LINES_2026, line: euerLine2026, privateLines: EUER_PRIVATE_LINES_2026, resolve: resolveEuerLine },
      aveuer: { lines: AVEUER_LINES_2026 },
    },
  ],
]);

const USTVA_REGISTRY = new Map<number, UstvaFormSet>([
  [
    2026,
    {
      formYear: 2026,
      unverifiedNote: null,
      ustva: {
        lines: USTVA_LINES_2026,
        prepaymentLines: USTVA_PREPAYMENT_LINES_2026,
        lineByKz: ustvaLineByKz,
        correctionLine: USTVA_CORRECTION_LINE_2026,
        prepaymentCorrectionLine: USTVA_PREPAYMENT_CORRECTION_LINE_2026,
      },
    },
  ],
  [
    2027,
    {
      formYear: 2027,
      unverifiedNote: USTVA_UNVERIFIED_NOTE_2027,
      ustva: {
        lines: USTVA_LINES_2027,
        prepaymentLines: USTVA_PREPAYMENT_LINES_2027,
        lineByKz: ustvaLineByKz2027,
        correctionLine: USTVA_CORRECTION_LINE_2027,
        prepaymentCorrectionLine: USTVA_PREPAYMENT_CORRECTION_LINE_2027,
      },
    },
  ],
]);

/**
 * Berichtsjahre, deren Anlage EÜR noch nicht veröffentlicht ist → letzte bekannte Fassung. Geprüft 2026-12-30: keine
 * Bekanntmachung der Anlage EÜR 2027 gefunden, ELSTER führt nur die Anleitung 2026 (die Anlage EÜR 2026 erschien am
 * 01.09.2026). Sobald 2027 vorliegt: Tabelle anlegen, in EUER_REGISTRY eintragen und die Zeile hier entfernen.
 */
const EUER_PENDING: ReadonlyMap<number, { formYear: number; checked: string }> = new Map([[2027, { formYear: 2026, checked: "30.12.2026" }]]);

/** Vorhandene Formularjahre, aufsteigend. */
export const EUER_FORM_YEARS: readonly number[] = [...EUER_REGISTRY.keys()].sort((a, b) => a - b);
export const USTVA_FORM_YEARS: readonly number[] = [...USTVA_REGISTRY.keys()].sort((a, b) => a - b);

export function euerForms(formYear: number): EuerFormSet | null {
  return EUER_REGISTRY.get(formYear) ?? null;
}

export function ustvaForms(formYear: number): UstvaFormSet | null {
  return USTVA_REGISTRY.get(formYear) ?? null;
}

/** Formularjahr der Anlage EÜR, das ohne Angabe für ein Berichtsjahr gilt: das Jahr selbst oder die letzte bekannte Fassung. */
export function defaultEuerFormYear(year: number): number {
  return EUER_PENDING.get(year)?.formYear ?? year;
}

/** Hinweis, wenn ein Berichtsjahr mangels Vordruck nach der letzten bekannten Fassung gerechnet ist, sonst null. */
export function euerFormPendingText(year: number, formYear: number): string | null {
  const p = EUER_PENDING.get(year);
  if (p === undefined || p.formYear !== formYear) return null;
  return `Vordruck ${year} noch nicht veröffentlicht (Stand ${p.checked}), Zeilen nach Vordruck ${formYear}. Vor der Abgabe am Vordruck ${year} prüfen.`;
}

export type { EuerLineInput, EuerLineResolution };
