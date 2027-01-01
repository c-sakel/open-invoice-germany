/**
 * Quartale und Fristen der OSS-Meldung (rein). Die Meldung ist bis zum letzten Tag des Folgemonats abzugeben (§ 18j Abs. 4
 * UStG). Fällt der Tag auf ein Wochenende oder einen Feiertag, verschiebt er sich NICHT (Quelle: COMPLIANCE.md, Abschnitt
 * One-Stop-Shop), anders als bei der Umsatzsteuer-Voranmeldung.
 */
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";

export interface OssQuarter {
  year: number;
  quarter: number;
}

/** Fortlaufende Nummer, damit Quartale vergleichbar sind. */
export const quarterIndex = (q: OssQuarter): number => q.year * 4 + q.quarter - 1;
export const quarterOfIndex = (index: number): OssQuarter => ({ year: Math.floor(index / 4), quarter: (index % 4) + 1 });

export function quarterOf(day: Date): OssQuarter {
  const p = berlinParts(day);
  return { year: p.year, quarter: Math.ceil(p.month / 3) };
}

/** Berliner Grenzen: `from` einschließlich, `to` ausschließlich. */
export function quarterRange(q: OssQuarter): { from: Date; to: Date } {
  return { from: berlinMidnight(q.year, q.quarter * 3 - 2, 1), to: berlinMidnight(q.year, q.quarter * 3 + 1, 1) };
}

/** Letzter Tag des Monats nach dem Quartal (`JJJJ-MM-TT`), ohne Verschiebung am Wochenende. */
export function ossDue(q: OssQuarter): string {
  return new Date(Date.UTC(q.year, q.quarter * 3 + 1, 0)).toISOString().slice(0, 10);
}

export const quarterEnded = (q: OssQuarter, now: Date): boolean => now.getTime() >= quarterRange(q).to.getTime();

/** Alle Quartale vom Beginn bis heute, neuestes zuerst. */
export function ossQuarters(since: Date, now: Date): OssQuarter[] {
  const first = quarterIndex(quarterOf(since));
  const out: OssQuarter[] = [];
  for (let i = quarterIndex(quarterOf(now)); i >= first; i--) out.push(quarterOfIndex(i));
  return out;
}

export const quarterLabel = (q: OssQuarter): string => `${q.quarter}. Quartal ${q.year}`;
