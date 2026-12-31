/**
 * Zuordnung eines Verbrauchstags zur Abrechnungsperiode eines Abos (Phase 18f), rein.
 *
 * Perioden sind halboffen `(S_{k-1}, S_k]`; `S_0` ist der naechste Stichtag (`nextRunDate`),
 * die erste offene Periode ist `(S_{-1}, S_0]` mit `S_{-1}` = ein Intervall vor `S_0`
 * (`periodRange`, wie im Lauf). Der Stichtag selbst gehoert zur endenden Periode. Spaetere
 * Stichtage entstehen per `advanceDate` ab `S_0` — genau wie im Lauf (`nextRunDate` wird
 * vom Stichtag aus fortgeschrieben).
 */
import { berlinParts } from "@/lib/berlin-time";
import { calendarDay } from "@/lib/date-only";
import { advanceDate, periodRange, type RecurInterval } from "@/lib/recurring";
import { UsageError } from "./usage-error";

export const MAX_USAGE_PERIOD_STEPS = 400;

/**
 * Stichtags-Anker fuer Lauf, BG-14/BG-26 und Perioden-Rueckrechnung. Abos mit Verbrauchszeilen
 * ohne festen `anchorDay` verankern am Tag des Startdatums (31.01. -> 28.02. -> 31.03. statt
 * Abdriften auf 28.), damit die Rueckrechnung der Perioden exakt den abgerechneten Stichtagen
 * entspricht. Abos ohne Verbrauchszeilen behalten ihr bisheriges Verhalten (nur `anchorDay`).
 */
export function effectiveAnchorDay(rec: { anchorDay: number | null; startDate: Date }, hasUsageLines: boolean): number | null {
  if (rec.anchorDay !== null) return rec.anchorDay;
  return hasUsageLines ? berlinParts(rec.startDate).day : null;
}

export interface UsagePeriodRecurring {
  nextRunDate: Date;
  interval: string;
  intervalCount: number;
  anchorDay: number | null;
  endDate: Date | null;
  /** Mit maxRuns: Verbrauch nach dem Ende der letzten noch moeglichen Periode wird abgelehnt (AFTER_END). */
  maxRuns?: number | null;
  issuedCount?: number;
}

export function resolveUsagePeriod(rec: UsagePeriodRecurring, usageDay: Date): { periodStart: Date; periodEnd: Date } {
  const interval = rec.interval as RecurInterval;
  const first = periodRange(rec.nextRunDate, interval, rec.intervalCount, rec.anchorDay);
  if (calendarDay(usageDay) <= calendarDay(first.start)) {
    throw new UsageError("PERIOD_BILLED", "Der Zeitraum ist bereits abgerechnet.");
  }
  let periodStart = first.start;
  let periodEnd = rec.nextRunDate;
  let steps = 0;
  while (calendarDay(usageDay) > calendarDay(periodEnd)) {
    if (++steps > MAX_USAGE_PERIOD_STEPS) throw new UsageError("IN_FUTURE", "Der Verbrauchstag liegt zu weit in der Zukunft.");
    periodStart = periodEnd;
    periodEnd = advanceDate(periodEnd, interval, rec.intervalCount, rec.anchorDay);
  }
  if (rec.endDate && calendarDay(periodEnd) > calendarDay(rec.endDate)) {
    throw new UsageError("AFTER_END", "Der Verbrauchstag liegt nach dem Ende des Abos.");
  }
  if (rec.maxRuns != null) {
    // Verbleibende Laeufe ab nextRunDate: der letzte Stichtag ist S_0 + (remaining - 1) Intervalle. periodEnd ist
    // S_0 + steps Intervalle (dieselbe Schrittfolge oben), also genuegt der Vergleich der Schrittzahl — ohne Schleife
    // ueber maxRuns (sonst Rechenaufwand proportional zu einem frei waehlbaren maxRuns).
    const remaining = Math.max(1, rec.maxRuns - (rec.issuedCount ?? 0));
    if (steps + 1 > remaining) {
      throw new UsageError("AFTER_END", "Der Verbrauchstag liegt nach dem Ende der letzten Abrechnungsperiode des Abos (maxRuns).");
    }
  }
  return { periodStart, periodEnd };
}
