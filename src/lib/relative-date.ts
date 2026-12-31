/**
 * Relative Faelligkeit fuer Listen und Belegansicht (Phase 13a). Bewusst reine
 * Tagesdifferenz statt Intl.RelativeTimeFormat (das ab ~7 Tagen auf Wochen/Monate
 * umschaltet — fuer ein Zahlungsziel unbrauchbar). Tagesgrenze nach Berliner Kalender ueber calendarDay:
 * dieselbe Konvention wie effectiveInvoiceStatus/listInvoices/dunning (date-only.ts) —
 * sonst zeigt die Liste nachts zwei Stunden "ueberfaellig", waehrend der Mahnlauf noch
 * "nicht faellig" sagt.
 */
import { calendarDay } from "./date-only";

export interface RelativeDue {
  text: string;
  overdue: boolean;
  days: number | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Nur diese Status koennen ueberfaellig sein; Entwuerfe, bezahlte und stornierte Belege nie. */
const OPEN_DUE_STATUSES = new Set(["FINALIZED", "SENT", "PARTIALLY_PAID"]);

/**
 * Ist `status` gesetzt und nicht offen (FINALIZED | SENT | PARTIALLY_PAID), liefert die Funktion
 * `null` — Aufrufer zeigen dann "—" ohne Ueberfaellig-Hinweis. Ohne `status` Verhalten wie bisher.
 */
export function relativeDueLabel(due: Date | null | undefined, now?: Date): RelativeDue;
export function relativeDueLabel(due: Date | null | undefined, now: Date | undefined, status: string): RelativeDue | null;
export function relativeDueLabel(due: Date | null | undefined, now: Date = new Date(), status?: string): RelativeDue | null {
  if (status !== undefined && !OPEN_DUE_STATUSES.has(status)) return null;
  if (!due) return { text: "—", overdue: false, days: null };
  const days = Math.round((calendarDay(due) - calendarDay(now)) / DAY_MS);
  if (days === 0) return { text: "heute fällig", overdue: false, days };
  if (days === 1) return { text: "morgen fällig", overdue: false, days };
  if (days > 1) return { text: `in ${days} Tagen`, overdue: false, days };
  if (days === -1) return { text: "seit 1 Tag überfällig", overdue: true, days };
  return { text: `seit ${-days} Tagen überfällig`, overdue: true, days };
}

/** Kurzform fuer eine Spalte, die schon "Fällig" heisst: "heute", "in 5 Tagen", "seit 12 Tagen" (rot anzeigen, wenn `overdue`). */
export function shortDue(due: RelativeDue): string {
  return due.text.replace(/ (über)?fällig$/, "");
}
