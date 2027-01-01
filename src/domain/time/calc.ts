/**
 * Zeiten in Geld (rein). Rundung in zwei festen Schritten, genau wie auf der Rechnung: Minuten -> tausendstel Stunden
 * (kaufmaennisch), dann Menge mal Stundensatz -> ganze Cent (kaufmaennisch). So steht in der Liste derselbe Betrag wie auf
 * der Position. 20 Minuten = 0,333 Std. x 90,00 EUR = 29,97 EUR.
 */
import { mulDivRoundHalfUp } from "@/lib/money";
import { computeLineNet } from "@/lib/pricing/line";

export const MAX_ENTRY_MINUTES = 24 * 60;

export function hoursMilli(minutes: number): number {
  return mulDivRoundHalfUp(minutes, 1000, 60);
}
export function timeCents(minutes: number, rateCents: number): number {
  return computeLineNet({ quantityMilli: hoursMilli(minutes), unitNetPriceCents: rateCents }).lineNetCents;
}
/** Angefangene Minuten zaehlen voll, mindestens eine. */
export function elapsedMinutes(startedAt: Date, now: Date): number {
  return Math.max(1, Math.ceil((now.getTime() - startedAt.getTime()) / 60_000));
}
/** 95 -> „1:35 Std.“ */
export function durationLabel(minutes: number): string {
  return `${clockDuration(minutes)} Std.`;
}
/** 95 -> „1:35“, so nimmt es auch das Eingabefeld wieder an. */
export function clockDuration(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * Getippte Dauer in Minuten: „1:30“, „1,5“, „1.5“, „2“, „90 min“, „1 h 30“, „,5“. Zahlen ohne Einheit sind Stunden. Leer = 0,
 * Unverständliches = null.
 */
export function parseDuration(input: string): number | null {
  const v = input.trim().toLowerCase().replace(/\s+/g, "");
  if (v === "") return 0;
  const clock = /^(\d{1,3})(?::|h|std\.?:?)([0-5]?\d)(?:m|min|min\.)?$/.exec(v);
  if (clock) return v.includes(":") && clock[2].length < 2 ? null : Number(clock[1]) * 60 + Number(clock[2]);
  const mins = /^(\d{1,5})(?:m|min|min\.|minuten)$/.exec(v);
  if (mins) return Number(mins[1]);
  const hours = /^(\d{0,3})(?:[.,](\d{1,3}))?(?:h|std\.?|stunden?)?$/.exec(v);
  if (!hours || (hours[1] === "" && hours[2] === undefined)) return null;
  return Number(hours[1] || 0) * 60 + Math.round((Number((hours[2] ?? "0").padEnd(3, "0")) * 60) / 1000);
}

const clockMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Minuten von Start bis Ende; liegt das Ende nicht nach dem Start, geht es über Mitternacht. */
export function minutesBetween(start: string, end: string): number {
  const diff = clockMinutes(end) - clockMinutes(start);
  return diff > 0 ? diff : diff + 24 * 60;
}
/** Uhrzeit plus Minuten, über Mitternacht hinweg. */
export function addMinutes(start: string, minutes: number): string {
  const t = (clockMinutes(start) + minutes) % (24 * 60);
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/** Montag der Woche, in der `day` liegt (JJJJ-MM-TT). */
export function mondayOf(day: string): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
}
/** Kalenderwoche nach ISO 8601. */
export function isoWeek(day: string): number {
  const thursday = new Date(Date.parse(`${mondayOf(day)}T00:00:00.000Z`) + 3 * 86_400_000);
  return 1 + Math.floor((thursday.getTime() - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / (7 * 86_400_000));
}
