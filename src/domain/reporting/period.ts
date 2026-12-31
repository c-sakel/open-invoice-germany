/** Auswertungszeiträume (Monat, Quartal, Jahr, frei) mit Vorjahreszeitraum; rein, in Berliner Kalendertagen. */
import { addIsoDays, addIsoMonths, anchorDayOf, formatIsoDayDe, isIsoDay } from "@/lib/iso-day";

export const PERIOD_KINDS = ["month", "quarter", "year", "custom"] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];

export interface ReportPeriod {
  kind: PeriodKind;
  fromDay: string;
  toDay: string;
  label: string;
  /** Gleicher Zeitraum im Vorjahr; bei laufendem Zeitraum nur bis zum heutigen Tag des Vorjahres. */
  previous: { fromDay: string; toDay: string };
  previousLabel: string;
  /** Der Zeitraum läuft noch; das Vorjahr ist entsprechend gekürzt. */
  running: boolean;
  /** Erster Tag des Zeitraums davor und danach (nicht bei freiem Zeitraum). */
  prevStart: string | null;
  nextStart: string | null;
}

const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const SPAN: Readonly<Record<Exclude<PeriodKind, "custom">, number>> = { month: 1, quarter: 3, year: 12 };
const yearBefore = (day: string): string => addIsoMonths(day, -12, anchorDayOf(day));

/** `from` ist irgendein Tag des Zeitraums (Standard heute); `to` gilt nur für den freien Zeitraum. */
export function reportPeriod(kind: PeriodKind, from: string | undefined, to: string | undefined, today: string): ReportPeriod {
  const day = from !== undefined && isIsoDay(from) ? from : today;
  let fromDay: string;
  let toDay: string;
  let label: string;
  if (kind === "custom") {
    const other = to !== undefined && isIsoDay(to) ? to : today;
    [fromDay, toDay] = day <= other ? [day, other] : [other, day];
    label = `${formatIsoDayDe(fromDay)} bis ${formatIsoDayDe(toDay)}`;
  } else {
    const [year, month] = [day.slice(0, 4), Number(day.slice(5, 7))];
    const first = kind === "year" ? 1 : kind === "quarter" ? Math.floor((month - 1) / 3) * 3 + 1 : month;
    fromDay = `${year}-${String(first).padStart(2, "0")}-01`;
    toDay = addIsoDays(addIsoMonths(fromDay, SPAN[kind]), -1);
    label = kind === "year" ? year : kind === "quarter" ? `${(first + 2) / 3}. Quartal ${year}` : `${MONTHS[month - 1]} ${year}`;
  }
  const running = fromDay <= today && toDay > today;
  const previous = { fromDay: addIsoMonths(fromDay, -12), toDay: yearBefore(running ? today : toDay) };
  return {
    kind, fromDay, toDay, label, previous,
    previousLabel: `${formatIsoDayDe(previous.fromDay)} bis ${formatIsoDayDe(previous.toDay)}`,
    running,
    prevStart: kind === "custom" ? null : addIsoMonths(fromDay, -SPAN[kind]),
    nextStart: kind === "custom" || toDay >= today ? null : addIsoDays(toDay, 1),
  };
}
