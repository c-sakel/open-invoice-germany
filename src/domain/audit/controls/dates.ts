/** Fristen der Kontrollen nach Berliner Kalender (rein, ohne Datenbank). */
import { berlinDateKey, berlinMidnight, berlinParts } from "@/lib/berlin-time";

const DAY_MS = 86_400_000;

/** Frist fuer unbare Vorgaenge (GoBD Rz. 47): so viele Tage darf ein Vorgang offen sein. */
export const RECORD_DAYS = 10;

/**
 * Beginn des Vormonats: alles davor haette bis zum Ende des Folgemonats gebucht sein muessen (GoBD Rz. 50, 87).
 * Beispiel: am 5. Maerz ist das der 1. Februar, der Januar ist also ueberfaellig.
 */
export function overdueBefore(now: Date): Date {
  const { year, month } = berlinParts(now);
  return berlinMidnight(year, month - 1, 1);
}

/** Juengster Monat (Index Jahr * 12 + Monat - 1), dessen Folgemonat vorbei ist. */
export function overdueMonthIndex(now: Date): number {
  const { year, month } = berlinParts(now);
  return year * 12 + (month - 1) - 2;
}

export const monthIndexOf = (d: Date): number => {
  const { year, month } = berlinParts(d);
  return year * 12 + (month - 1);
};

export const monthOfIndex = (i: number): { year: number; month: number } => ({ year: Math.floor(i / 12), month: (i % 12) + 1 });

const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
export const monthText = (i: number): string => {
  const m = monthOfIndex(i);
  return `${MONTHS[m.month - 1]} ${m.year}`;
};

/** Berliner Mitternacht vor `days` Tagen: aelter als `days` Tage heisst davor. */
export function daysBefore(now: Date, days: number): Date {
  const { year, month, day } = berlinParts(now);
  return berlinMidnight(year, month, day - days);
}

/** Ganze Berliner Kalendertage von `from` bis `to`. */
export function dayDiff(from: Date, to: Date): number {
  return Math.round((Date.parse(berlinDateKey(to)) - Date.parse(berlinDateKey(from))) / DAY_MS);
}

export function germanDay(d: Date): string {
  const k = berlinDateKey(d);
  return `${k.slice(8, 10)}.${k.slice(5, 7)}.${k.slice(0, 4)}`;
}

/** "1 Beleg" / "3 Belege". */
export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
