/**
 * Tagesgenaue Vergleiche: einzige Quelle fuer "Kalendertag von X" in Rechnungsstatus, Listen, Dashboard, Benachrichtigungen,
 * Mahnuebersicht, Zinsen und Zahlungsverhalten. Es gilt der Berliner Tag, unabhaengig von der Zeitzone des Prozesses. Reine
 * Kalenderdaten (UTC-Mitternacht) bleiben derselbe Tag; Zeitpunkte (jetzt, Rechnungsdatum mit Uhrzeit) zaehlen zu dem Tag,
 * den die Wanduhr zeigt.
 */
import { berlinCalendarDay } from "./berlin-time";

/** Kalendertag als vergleichbare Zahl (UTC-Mitternacht des Berliner Tages in Millisekunden). */
export function calendarDay(d: Date): number {
  return berlinCalendarDay(d).getTime();
}
