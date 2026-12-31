/**
 * Stand der Vorarbeiten fuer eine Umsatzsteuer-Voranmeldung (Seite "Umsatzsteuer vorbereiten"): offene Punkte der Monate
 * des Zeitraums und der erste Monat davor, der noch nicht geschlossen ist. Nur lesend; Zahlen und Regeln kommen aus
 * `listPeriods`, geschlossen wird weiter nur ueber `closePeriod`.
 */
import { dbInternal } from "@/lib/db";
import { berlinParts } from "@/lib/berlin-time";
import { listPeriods, type PeriodView } from "../../period";
import { periodMonths, periodRange, type ReportPeriod } from "../deadlines";

export interface VatPreparation {
  /** Monate des Zeitraums ab Buchfuehrungsbeginn. */
  months: PeriodView[];
  unbookedDocuments: number;
  /** Buchungen, die der naechste Lauf noch von selbst erledigt. */
  waitingTasks: number;
  blockedTasks: number;
  openBankTransactions: number;
  ignoredBankTransactions: number;
  missingReceipts: number;
  /** Zeitraum abgelaufen? */
  ended: boolean;
  /** Erster offener Monat vor dem Zeitraum (Monate schliessen nur der Reihe nach), sonst null. */
  earlierOpen: { year: number; month: number } | null;
}

export async function vatPreparation(orgId: string, input: { year: number; period: ReportPeriod; now: Date }): Promise<VatPreparation> {
  const { year, period, now } = input;
  const { firstMonth, lastMonth } = periodMonths(period);
  const [settings, periods, closed] = await Promise.all([
    dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { bookkeepingStart: true } }),
    listPeriods(orgId, { year }),
    dbInternal.accountingPeriod.findMany({ where: { orgId, status: "CLOSED", year: { lte: year } }, select: { year: true, month: true } }),
  ]);
  const start = settings?.bookkeepingStart ? berlinParts(settings.bookkeepingStart) : null;
  const startIndex = start ? start.year * 12 + start.month - 1 : null;
  const months = periods.filter((p) => p.month >= firstMonth && p.month <= lastMonth && (startIndex === null || p.year * 12 + p.month - 1 >= startIndex));

  const closedSet = new Set(closed.map((c) => c.year * 12 + c.month - 1));
  let earlierOpen: VatPreparation["earlierOpen"] = null;
  for (let i = startIndex ?? Infinity; i < year * 12 + firstMonth - 1; i += 1) {
    if (closedSet.has(i)) continue;
    earlierOpen = { year: Math.floor(i / 12), month: (i % 12) + 1 };
    break;
  }
  const sum = (pick: (p: PeriodView) => number): number => months.reduce((s, p) => s + pick(p), 0);
  return {
    months,
    unbookedDocuments: sum((p) => p.unbookedDocuments),
    waitingTasks: sum((p) => p.openTasks),
    blockedTasks: sum((p) => p.blockedTasks),
    openBankTransactions: sum((p) => p.openBankTransactions),
    ignoredBankTransactions: sum((p) => p.ignoredBankTransactions),
    missingReceipts: sum((p) => p.missingReceipts),
    ended: periodRange(year, period).to.getTime() <= now.getTime(),
    earlierOpen,
  };
}
