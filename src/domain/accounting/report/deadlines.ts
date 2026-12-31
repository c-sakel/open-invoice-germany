/**
 * Fristen der Meldungen (rein): USt-Voranmeldung (§ 18 Abs. 1 UStG), Sondervorauszahlung (§ 47 UStDV),
 * Zusammenfassende Meldung (§ 18a Abs. 1 UStG). Faellt ein Fristende auf Samstag, Sonntag oder einen bundeseinheitlichen
 * Feiertag, gilt der naechste Werktag (§ 108 Abs. 3 AO). Landesfeiertage sind nicht abgebildet (`LANDESFEIERTAGE_HINWEIS`).
 *
 * Faelligkeitstage sind Kalendertage als UTC-Mitternacht (date-only-Konvention von `nextBusinessDay`);
 * Zeitraumgrenzen sind Berliner Mitternacht (wie die Buchungsdaten im Journal).
 */
import { berlinMidnight } from "@/lib/berlin-time";
import { nextBusinessDay } from "@/lib/german-holidays";
import { VAT_DUE_DAY, ZM_DUE_DAY } from "../constants";

export const LANDESFEIERTAGE_HINWEIS =
  "Landesfeiertage sind nicht berücksichtigt; fällt die Frist auf einen Feiertag Ihres Bundeslandes, gilt der nächste Werktag.";

/** Zeitraumschluessel: Monat "01".."12" oder Quartal "Q1".."Q4". */
export type ReportPeriod = string;

export interface PeriodMonths {
  readonly firstMonth: number;
  readonly lastMonth: number;
}

const MONTH_RE = /^(0[1-9]|1[0-2])$/;
const QUARTER_RE = /^Q([1-4])$/;

const MONTHS: readonly ReportPeriod[] = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"];
const QUARTERS: readonly ReportPeriod[] = ["Q1", "Q2", "Q3", "Q4"];

/** Zeitraeume eines Jahres bei monatlicher bzw. vierteljaehrlicher Meldung. */
export function reportPeriodsOf(kind: "MONTH" | "QUARTER"): readonly ReportPeriod[] {
  return kind === "MONTH" ? MONTHS : QUARTERS;
}

/** Erster und letzter Monat (1..12) des Zeitraums; ungueltiger Schluessel wirft einen Fehler. */
export function periodMonths(period: ReportPeriod): PeriodMonths {
  if (MONTH_RE.test(period)) {
    const m = Number(period);
    return { firstMonth: m, lastMonth: m };
  }
  const q = QUARTER_RE.exec(period);
  if (q) {
    const n = Number(q[1]);
    return { firstMonth: (n - 1) * 3 + 1, lastMonth: n * 3 };
  }
  throw new Error("Ungültiger Zeitraumschlüssel");
}

/** Berliner Tagesgrenzen des Zeitraums: `from` einschliesslich, `to` ausschliesslich (Mitternacht des Folgetags). */
export function periodRange(year: number, period: ReportPeriod): { from: Date; to: Date } {
  const { firstMonth, lastMonth } = periodMonths(period);
  return { from: berlinMidnight(year, firstMonth, 1), to: berlinMidnight(year, lastMonth + 1, 1) };
}

/** `day`. Tag des Monats nach `monthsAfterEnd` Monaten nach dem Ende des Zeitraums, auf den naechsten Werktag verschoben. */
function dueAfterPeriod(year: number, period: ReportPeriod, monthsAfterEnd: number, day: number): Date {
  const { lastMonth } = periodMonths(period);
  return nextBusinessDay(new Date(Date.UTC(year, lastMonth - 1 + monthsAfterEnd, day)));
}

/** Faelligkeit der Umsatzsteuer-Voranmeldung: 10. Tag nach Zeitraumende, mit Dauerfristverlaengerung einen Monat spaeter. */
export function vatReturnDue(year: number, period: ReportPeriod, permanentExtension: boolean): Date {
  return dueAfterPeriod(year, period, permanentExtension ? 2 : 1, VAT_DUE_DAY);
}

/** Faelligkeit der Sondervorauszahlung: 10.02. des Jahres. */
export function specialPrepaymentDue(year: number): Date {
  return nextBusinessDay(new Date(Date.UTC(year, 1, VAT_DUE_DAY)));
}

/** Faelligkeit der Zusammenfassenden Meldung: 25. Tag nach Ablauf des Meldezeitraums. */
export function zmDue(year: number, period: ReportPeriod): Date {
  return dueAfterPeriod(year, period, 1, ZM_DUE_DAY);
}
