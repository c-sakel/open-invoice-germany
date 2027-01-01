import { monthName } from "@/components/finance/finance-ui";
import type { PeriodView } from "@/domain/accounting/period";

export type MonthState = "BEFORE" | "DONE" | "OPEN" | "CURRENT" | "FUTURE";

export interface MonthCell {
  month: number;
  state: MonthState;
  /** Offene Punkte (Belege, Zahlungen, fehlende Belege, Buchungen). */
  open: number;
}

export interface MonthStripData {
  year: number;
  headline: string;
  cells: MonthCell[];
  /** Ungebuchte Belege ohne Datum: sie gehoeren noch zu keinem Monat, also darf nichts "fertig" heissen. */
  undated: number;
}

type PeriodCounts = Pick<PeriodView, "month" | "status" | "openTasks" | "blockedTasks" | "unbookedDocuments" | "openBankTransactions" | "missingReceipts">;

/** Offenes je Monat; `unbookedDocuments` enthaelt auch Belege mit wartender Buchungsaufgabe, daher nicht addieren. */
const openCount = (p: PeriodCounts): number => Math.max(p.unbookedDocuments, p.openTasks + p.blockedTasks) + p.openBankTransactions + p.missingReceipts;

/**
 * Zwoelf Felder "wie weit ist mein Buch". Fertig ist ein vergangener Monat, der geschlossen ist oder in dem nichts mehr offen
 * ist. Die Ueberschrift nennt nur, was lueckenlos ab dem Beginn fertig ist.
 */
export function monthStrip(periods: readonly PeriodCounts[], year: number, today: { year: number; month: number }, start: { year: number; month: number } | null, undated = 0): MonthStripData {
  const startIndex = start ? start.year * 12 + start.month : -Infinity;
  const nowIndex = today.year * 12 + today.month;
  const cells = periods.map((p): MonthCell => {
    const index = year * 12 + p.month;
    const open = openCount(p);
    if (index < startIndex) return { month: p.month, state: "BEFORE", open: 0 };
    if (index > nowIndex) return { month: p.month, state: "FUTURE", open };
    if (p.status === "CLOSED") return { month: p.month, state: "DONE", open: 0 };
    if (index === nowIndex) return { month: p.month, state: "CURRENT", open };
    return { month: p.month, state: open === 0 ? "DONE" : "OPEN", open };
  });
  const relevant = cells.filter((c) => c.state !== "BEFORE");
  const firstNotDone = relevant.findIndex((c) => c.state !== "DONE");
  const done = firstNotDone === -1 ? relevant : relevant.slice(0, firstNotDone);
  const next = firstNotDone === -1 ? undefined : relevant[firstNotDone];
  const last = done.at(-1);
  let headline: string;
  if (last && undated === 0) headline = next ? `Dein Buch ist bis ${monthName(last.month)} fertig` : `Dein Buch ${year} ist fertig`;
  else if (next?.state === "OPEN") headline = `Im ${monthName(next.month)} ${next.open === 1 ? "ist noch 1 Punkt" : `sind noch ${next.open} Punkte`} offen`;
  else headline = `Dein Buch ${year}`;
  return { year, headline, cells, undated };
}
