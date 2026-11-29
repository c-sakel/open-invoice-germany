/**
 * Formelschutz fuer Exporte (rein): erkennt Texte, die eine Tabellenkalkulation als Formel auswerten wuerde
 * (OWASP CSV Injection). Gemeinsame Regel fuer CSV-Schreiber, DATEV-Format und Buchungskern.
 */
import { toCp1252Text } from "@/lib/cp1252";

/** Fuehrende Leerraeume und unsichtbare Zeichen (Zero-Width, BOM, NBSP, NUL), die Tabellenkalkulationen ueberspringen. */
export const FORMULA_START = /^[\s\u0000\u00a0\u200b\u200c\u200d\u2060\ufeff　]*[=+\-@\t\r＝＋－＠]/;

/** Text wie nach CP1252-Kodierung, Steuerzeichen (inkl. CR, LF, Tab) zu Leerzeichen, getrimmt. */
export function cleanExportText(s: string): string {
  // Zuerst wie der Encoder abbilden, dann pruefen: sonst legt die Abbildung (U+00AD, U+2212, ...) einen Formelstart frei.
  return toCp1252Text(s).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
}

/** Beginnt der Text (nach Abbildung und Bereinigung) mit einem Formelzeichen? Dann stellen Exporte einen Apostroph voran. */
export function startsWithFormula(s: string): boolean {
  return FORMULA_START.test(cleanExportText(s));
}
