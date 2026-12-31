/** Planung der Fortsetzung eines pausierten Abos ohne Nachholen versaeumter Perioden (rein). */
import { calendarDay } from "@/lib/date-only";
import { advanceDate, type RecurInterval } from "@/lib/recurring";
import { berlinDateKey } from "@/lib/berlin-time";

export const MAX_SKIP_STEPS = 400;
/** Hoechstzahl Rechnungen je Abo und Lauf (Abo-Lauf, runDueRecurring); weitere folgen im naechsten Lauf. */
export const MAX_INVOICES_PER_RUN = 24;

export interface SkipMissedInput {
  nextRunDate: Date;
  interval: RecurInterval;
  intervalCount: number;
  anchorDay: number | null;
  endDate: Date | null;
  now: Date;
  /** Periodenende des aeltesten offenen (nicht abgerechneten, nicht stornierten) Verbrauchs. */
  oldestOpenUsagePeriodEnd: Date | null;
}

export type SkipMissedPlan =
  | { kind: "UNCHANGED" }
  | { kind: "ADVANCE"; nextRunDate: Date; skipped: number }
  | { kind: "BILL_FALLBACK"; reason: string }
  | { kind: "ENDS"; reason: string };

/** Stichtage sind Mittagswerte (normalizeToNoon); verglichen wird der Berliner Kalendertag. */
const localKey = berlinDateKey;

export function planSkipMissed(input: SkipMissedInput): SkipMissedPlan {
  const today = berlinDateKey(input.now);
  if (localKey(input.nextRunDate) >= today) return { kind: "UNCHANGED" };
  let cur = input.nextRunDate;
  let skipped = 0;
  while (localKey(cur) < today) {
    if (skipped >= MAX_SKIP_STEPS) return { kind: "BILL_FALLBACK", reason: "Zu viele versaeumte Perioden, Rueckstand wird abgerechnet." };
    cur = advanceDate(cur, input.interval, input.intervalCount, input.anchorDay);
    skipped += 1;
  }
  if (input.endDate && calendarDay(cur) > calendarDay(input.endDate)) {
    return { kind: "ENDS", reason: "Das Enddatum liegt im uebersprungenen Zeitraum, das Abo bleibt pausiert." };
  }
  if (input.oldestOpenUsagePeriodEnd && localKey(input.oldestOpenUsagePeriodEnd) < localKey(cur)) {
    return { kind: "BILL_FALLBACK", reason: "Offener Verbrauch in uebersprungenen Perioden, Rueckstand wird abgerechnet." };
  }
  return { kind: "ADVANCE", nextRunDate: cur, skipped };
}

/** Anzahl versaeumter Stichtage (vor dem heutigen Berliner Tag), hoechstens MAX_SKIP_STEPS. */
export function countMissedStichtage(input: {
  nextRunDate: Date;
  interval: RecurInterval;
  intervalCount: number;
  anchorDay: number | null;
  now: Date;
}): number {
  const today = berlinDateKey(input.now);
  let cur = input.nextRunDate;
  let n = 0;
  while (localKey(cur) < today && n < MAX_SKIP_STEPS) {
    cur = advanceDate(cur, input.interval, input.intervalCount, input.anchorDay);
    n += 1;
  }
  return n;
}
