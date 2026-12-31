/**
 * Erkennt an frueheren Belegen oder Zahlungen eines Lieferanten, dass eine Ausgabe regelmaessig kommt (rein, ohne Datenbank).
 * Monatlich und vierteljaehrlich braucht drei aehnliche Betraege in gleichem Abstand, jaehrlich zwei fast gleiche.
 */
import { isoDaysBetween } from "@/lib/iso-day";
import type { ExpenseInterval } from "@/schemas/expense";
import { withinTolerance } from "./schedule";

export interface PastExpense {
  id: string;
  day: string;
  cents: number;
}

export interface DetectedInterval {
  interval: ExpenseInterval;
  /** Juengster Eintrag der Reihe: Vorlage fuer Betrag und Termin. */
  last: PastExpense;
  count: number;
}

const RULES: readonly { interval: ExpenseInterval; from: number; to: number; min: number; toleranceBp: number }[] = [
  { interval: "MONTHLY", from: 25, to: 36, min: 3, toleranceBp: 1500 },
  { interval: "QUARTERLY", from: 80, to: 102, min: 3, toleranceBp: 1500 },
  { interval: "YEARLY", from: 350, to: 380, min: 2, toleranceBp: 1000 },
];
/** Liegt der letzte Eintrag weiter zurueck als Abstand plus so viele Tage, ist die Reihe vorbei. */
const STALE_DAYS = 30;

export function detectInterval(entries: readonly PastExpense[], today: string): DetectedInterval | null {
  const sorted = [...entries].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.id < b.id ? 1 : -1));
  const last = sorted[0];
  if (last === undefined) return null;
  for (const r of RULES) {
    if (isoDaysBetween(last.day, today) > r.to + STALE_DAYS) continue;
    let prev = last;
    let count = 1;
    for (const e of sorted.slice(1)) {
      if (!withinTolerance(last.cents, e.cents, r.toleranceBp)) continue;
      const gap = isoDaysBetween(e.day, prev.day);
      // Zu nah am vorigen Eintrag: nicht regelmaessig, sondern oefter.
      if (gap < r.from) break;
      if (gap > r.to) break;
      prev = e;
      count++;
    }
    if (count >= r.min) return { interval: r.interval, last, count };
  }
  return null;
}
