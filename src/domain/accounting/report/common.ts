/**
 * Gemeinsame Festwerte der Berichte (EÜR, USt-VA, ZM, Kurzauswertung): feste Kopftexte und die Optionen der
 * Lese-Transaktion. Berichte sind Vorerfassung (Betreiber-Antwort F3 b), verbindlich bucht die Kanzlei.
 */

/** Fester Kopf jeder Berichtsansicht. */
export const REPORT_DISCLAIMER = "Vorerfassung, verbindlich ist die Buchführung der Kanzlei";

/** Zusätzlicher Kopf bei unvollständigem Geschäftsjahr (PARTIAL). */
export const REPORT_PARTIAL_WARNING = "unvollständig, nicht zur Abgabe";

/** Lese-Transaktion der Berichte (ohne Sperre): großzügige Laufzeit für Jahresauswertungen über viele Buchungen. */
export const REPORT_TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;

export interface ReportHeaderTexts {
  disclaimer: string;
  /** Nur bei PARTIAL gesetzt. */
  partialWarning: string | null;
}

export function reportHeaderTexts(partial: boolean): ReportHeaderTexts {
  return { disclaimer: REPORT_DISCLAIMER, partialWarning: partial ? REPORT_PARTIAL_WARNING : null };
}
