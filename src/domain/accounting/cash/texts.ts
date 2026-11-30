/**
 * Feste Texte des Kassenbuchs (nie Eingabeinhalt). Das Kassenbuch ist ein Aufzeichnungswerkzeug für Bargeld, kein
 * Kassensystem: elektronische Aufzeichnungssysteme (offene Ladenkasse, Registrierkasse) sind nicht abgedeckt.
 */
export const CASH_BOOK_NOTICE = "Kein Kassensystem: offene Ladenkasse und Registrierkasse (elektronische Aufzeichnungssysteme) sind nicht abgedeckt.";

/** Text des Differenz-Eintrags eines Kassensturzes. */
export const CASH_COUNT_DIFF_TEXT = "Kassendifferenz laut Kassensturz";

/** Text eines Gegeneintrags (Storno) zum Eintrag mit der laufenden Nummer `seq`. */
export function cashReversalText(seq: number): string {
  return `Storno zu Kassenbucheintrag Nr. ${seq}`;
}

export const CASH_BOOK_NOT_FOUND = "Kassenbuch nicht gefunden.";
export const CASH_ENTRY_NOT_FOUND = "Kassenbucheintrag nicht gefunden.";
export const CASH_RECEIPT_NOT_FOUND = "Beleg nicht gefunden.";

/** Kennungen in `AccountingError.details` (feste Werte, keine Eingaben). */
export const CASH_DETAIL = {
  NAME_IN_USE: "NAME_IN_USE",
  NOT_EMPTY: "CASH_NOT_EMPTY",
  ACCOUNT_IN_USE: "ACCOUNT_IN_USE",
  ACCOUNT_NOT_CASH_CAPABLE: "ACCOUNT_NOT_CASH_CAPABLE",
  DAY_PREFIX: "DAY:",
} as const;
