/** Geldvorschau rechnen (rein, ohne Datenbank): Posten auf Wochen verteilen und den Kontostand fortschreiben. */
import { addIsoDays, isoDayDate } from "@/lib/iso-day";

export type ForecastKind = "INVOICE" | "SUBSCRIPTION" | "RECEIPT" | "EXPENSE" | "VAT";

export interface ForecastItem {
  kind: ForecastKind;
  /** Erwarteter Tag (JJJJ-MM-TT). */
  day: string;
  label: string;
  /** Woher der Betrag oder der Tag kommt, wenn es nicht selbstverstaendlich ist. */
  note: string | null;
  href: string;
  /** Eingang positiv, Ausgang negativ. */
  cents: number;
}

export interface ForecastWeek {
  from: string;
  to: string;
  inCents: number;
  outCents: number;
  /** Stand am Ende der Woche. */
  endCents: number;
  items: ForecastItem[];
}

export const FORECAST_DAYS = 91;

/** Von heute bis zum Sonntag, danach volle Wochen, bis mindestens drei Monate erreicht sind. */
export function forecastWeeks(today: string): { from: string; to: string }[] {
  const weekday = (isoDayDate(today).getUTCDay() + 6) % 7; // Montag = 0
  const out = [{ from: today, to: addIsoDays(today, 6 - weekday) }];
  while (out.at(-1)!.to < addIsoDays(today, FORECAST_DAYS)) {
    const from = addIsoDays(out.at(-1)!.to, 1);
    out.push({ from, to: addIsoDays(from, 6) });
  }
  return out;
}

export function buildWeeks(today: string, startCents: number, items: readonly ForecastItem[]): ForecastWeek[] {
  let endCents = startCents;
  return forecastWeeks(today).map(({ from, to }) => {
    const mine = items.filter((i) => i.day >= from && i.day <= to).sort((a, b) => a.day.localeCompare(b.day) || b.cents - a.cents || a.label.localeCompare(b.label));
    const inCents = mine.reduce((sum, i) => sum + Math.max(0, i.cents), 0);
    const outCents = mine.reduce((sum, i) => sum + Math.max(0, -i.cents), 0);
    endCents += inCents - outCents;
    return { from, to, inCents, outCents, endCents, items: mine };
  });
}
