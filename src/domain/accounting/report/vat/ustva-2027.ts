/**
 * Umsatzsteuer-Voranmeldung 2027 (USt 1 A) und Anmeldung der Sondervorauszahlung 2027 (USt 1 H), abgeleitet aus den
 * Tabellen 2026 (rein).
 *
 * Prüfnotiz (2026-12-30), Quellen FORM_SOURCES.USTVA_2027 und USTVA_GUIDE_2027:
 * - BMF-Schreiben vom 18.12.2026 (veröffentlicht 22.12.2026), Wiedergabe bei DATEV: einzige inhaltliche Änderung ist der
 *   Durchschnittssatz für Land- und Forstwirte in Zeile 18 (Kz 76/80, hier nicht abgebildet); die übrigen Änderungen
 *   gegenüber 2026 „dienen der zeitlichen Anpassung oder sind redaktioneller oder drucktechnischer Art“.
 * - Amtliche ELSTER-Anleitung zur UStVA 2027: nennt für die hier verwendeten Zeilen 13, 14, 19, 23, 25, 26, 30, 32, 34 und
 *   38 bis 41 (einzeln oder als Zeilenbereich) denselben Inhalt wie 2026. Kennzahlen nennt sie nicht.
 * - Das PDF des Vordrucks selbst war nicht abrufbar. Deshalb verified = false und page = null für jede Zeile und ein
 *   Hinweis im Bericht. Nach der Prüfung am PDF: VERIFIED_2027 auf true, Hinweis auf null, Prüfsumme in sources.ts.
 */
import type { UstvaFormLine, UstvaMarkLine } from "../forms/types";
import { USTVA_CORRECTION_LINE_2026, USTVA_LINES_2026, USTVA_PREPAYMENT_CORRECTION_LINE_2026, USTVA_PREPAYMENT_LINES_2026 } from "./ustva-2026";

const VERIFIED_2027 = false;

export const USTVA_UNVERIFIED_NOTE_2027 =
  "Vordruck 2027: Laut BMF-Schreiben vom 18.12.2026 ohne inhaltliche Änderung der hier verwendeten Zeilen gegenüber 2026. Zeilen und Kennzahlen sind noch nicht am Vordruck selbst geprüft; vor der Übernahme vergleichen.";

function to2027<T extends UstvaFormLine | UstvaMarkLine>(l: T): T {
  return { ...l, verified: VERIFIED_2027, source: "USTVA_2027", page: null };
}

export const USTVA_LINES_2027: readonly UstvaFormLine[] = USTVA_LINES_2026.map(to2027);

/** Texte mit Jahreszahl (zeitliche Anpassung); Zeilen, Kennzahl 38 und Rechenregeln wie 2026. */
const PREPAYMENT_TEXT_2027: Readonly<Record<number, string>> = {
  8: "1. Summe der verbleibenden Umsatzsteuer-Vorauszahlungen zuzüglich der zu berücksichtigenden Sondervorauszahlung für das Kalenderjahr 2026",
  9: "2. Davon 1/11 = Sondervorauszahlung 2027",
};
export const USTVA_PREPAYMENT_LINES_2027: readonly UstvaFormLine[] = USTVA_PREPAYMENT_LINES_2026.map((l) => ({ ...to2027(l), text: PREPAYMENT_TEXT_2027[l.line] ?? l.text }));

export const USTVA_CORRECTION_LINE_2027: UstvaMarkLine = to2027(USTVA_CORRECTION_LINE_2026);
export const USTVA_PREPAYMENT_CORRECTION_LINE_2027: UstvaMarkLine = to2027(USTVA_PREPAYMENT_CORRECTION_LINE_2026);

/** Zeile der USt 1 A 2027 zu einer Kennzahl (Bemessungsgrundlage oder Steuer), sonst null. */
export function ustvaLineByKz2027(kz: number): UstvaFormLine | null {
  return USTVA_LINES_2027.find((l) => l.kz === kz || l.taxKz === kz) ?? null;
}
