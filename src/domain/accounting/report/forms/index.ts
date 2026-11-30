/**
 * Register der Formulartabellen je Formularjahr (rein). Ein neues Formularjahr ist eine neue Datei je Formular nach dem
 * Muster von 2026 plus ein Eintrag hier. Fehlt das Jahr, liefert formSet null (Aufrufer: FORM_YEAR_MISSING, Bericht nur je
 * EÜR-Schlüssel).
 */
import { AVEUER_LINES_2026 } from "../euer/aveuer-2026";
import { EUER_LINES_2026, EUER_PRIVATE_LINES_2026, euerLine2026, resolveEuerLine, type EuerLineInput, type EuerLineResolution } from "../euer/lines-2026";
import { USTVA_CORRECTION_LINE_2026, USTVA_LINES_2026, USTVA_PREPAYMENT_CORRECTION_LINE_2026, USTVA_PREPAYMENT_LINES_2026, ustvaLineByKz } from "../vat/ustva-2026";
import type { AveuerFormLine, EuerFormLine, UstvaFormLine, UstvaMarkLine } from "./types";

export interface FormSet {
  formYear: number;
  euer: {
    lines: readonly EuerFormLine[];
    line: (n: number) => EuerFormLine | null;
    privateLines: { WITHDRAWAL: number; DEPOSIT: number };
    resolve: (input: EuerLineInput) => EuerLineResolution;
  };
  aveuer: { lines: readonly AveuerFormLine[] };
  ustva: {
    lines: readonly UstvaFormLine[];
    prepaymentLines: readonly UstvaFormLine[];
    lineByKz: (kz: number) => UstvaFormLine | null;
    /** „Berichtigte Anmeldung“ der Voranmeldung (USt 1 A) und der Sondervorauszahlung (USt 1 H). */
    correctionLine: UstvaMarkLine;
    prepaymentCorrectionLine: UstvaMarkLine;
  };
}

const SET_2026: FormSet = {
  formYear: 2026,
  euer: { lines: EUER_LINES_2026, line: euerLine2026, privateLines: EUER_PRIVATE_LINES_2026, resolve: resolveEuerLine },
  aveuer: { lines: AVEUER_LINES_2026 },
  ustva: {
    lines: USTVA_LINES_2026,
    prepaymentLines: USTVA_PREPAYMENT_LINES_2026,
    lineByKz: ustvaLineByKz,
    correctionLine: USTVA_CORRECTION_LINE_2026,
    prepaymentCorrectionLine: USTVA_PREPAYMENT_CORRECTION_LINE_2026,
  },
};

const REGISTRY = new Map<number, FormSet>([[2026, SET_2026]]);

/** Vorhandene Formularjahre, aufsteigend. */
export const FORM_YEARS: readonly number[] = [...REGISTRY.keys()].sort((a, b) => a - b);

export function formSet(formYear: number): FormSet | null {
  return REGISTRY.get(formYear) ?? null;
}

export type { EuerLineInput, EuerLineResolution };
