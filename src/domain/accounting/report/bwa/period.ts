/**
 * Zeitraum der BWA und GuV: Monat `01`..`12`, Quartal `Q1`..`Q4` oder ganzes Jahr `YEAR`. Rein, ohne Datenbank.
 * „Seit Jahresbeginn“ reicht immer von Januar bis zum letzten Monat des Zeitraums.
 */
export const RESULT_PERIOD_PATTERN = /^(0[1-9]|1[0-2]|Q[1-4]|YEAR)$/;
export type ResultPeriod = string;

export interface PeriodMonths {
  /** Erster und letzter Monat (1 bis 12, einschließlich). */
  from: number;
  to: number;
}

const MONTHS: readonly string[] = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

export function isResultPeriod(v: string): boolean {
  return RESULT_PERIOD_PATTERN.test(v);
}

export function periodMonths(period: ResultPeriod): PeriodMonths {
  if (period === "YEAR") return { from: 1, to: 12 };
  if (period.startsWith("Q")) {
    const q = Number(period.slice(1));
    return { from: q * 3 - 2, to: q * 3 };
  }
  const m = Number(period);
  return { from: m, to: m };
}

/** „Dezember 2026“, „4. Quartal 2026“, „Jahr 2026“. */
export function resultPeriodLabel(period: ResultPeriod, year: number): string {
  if (period === "YEAR") return `Jahr ${year}`;
  if (period.startsWith("Q")) return `${period.slice(1)}. Quartal ${year}`;
  return `${MONTHS[Number(period) - 1] ?? period} ${year}`;
}

/** Satzanfang: „Im Dezember 2026“, „Im 4. Quartal 2026“, „Im Jahr 2026“. */
export const inPeriod = (period: ResultPeriod, year: number): string => `Im ${resultPeriodLabel(period, year)}`;

/** Vorbelegung: der zuletzt abgeschlossene Monat; im Januar der Dezember des Vorjahres, wenn es das Jahr gibt. */
export function defaultResultPeriod(years: readonly number[], today: { year: number; month: number }, wantedYear?: number): { year: number; period: ResultPeriod } {
  const two = (m: number): string => String(m).padStart(2, "0");
  if (wantedYear !== undefined) {
    if (wantedYear < today.year) return { year: wantedYear, period: "YEAR" };
    if (wantedYear > today.year) return { year: wantedYear, period: "01" };
    return { year: wantedYear, period: two(Math.max(1, today.month - 1)) };
  }
  if (today.month === 1 && years.includes(today.year - 1)) return { year: today.year - 1, period: "12" };
  if (years.includes(today.year)) return { year: today.year, period: two(Math.max(1, today.month - 1)) };
  const last = years[years.length - 1];
  return last === undefined ? { year: today.year, period: two(Math.max(1, today.month - 1)) } : { year: last, period: last < today.year ? "YEAR" : "01" };
}
