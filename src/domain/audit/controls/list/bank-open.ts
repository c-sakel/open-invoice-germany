import { dbInternal } from "@/lib/db";
import { paymentsToAssignWhere } from "@/domain/dashboard/todo";
import { daysBefore, germanDay, overdueBefore, plural, RECORD_DAYS } from "../dates";
import type { ControlDef } from "../types";
import { berlinDateKey } from "@/lib/berlin-time";

/** Buchungstage der Bank sind Kalendertage als UTC-Mitternacht. */
const bankDay = (d: Date): Date => new Date(`${berlinDateKey(d)}T00:00:00.000Z`);

export const bankOpen: ControlDef = {
  key: "BANK_OPEN",
  group: "GELD",
  title: "Jeder Bankumsatz ist zugeordnet",
  why: "Jede Bewegung auf dem Konto gehört zu einer Rechnung, einem Beleg oder einer Kategorie. Offene Umsätze sind Lücken in der Buchhaltung.",
  rz: "GoBD Rz. 47, 50",
  href: "/bankabgleich",
  action: "Zuordnen",
  onStartPage: true,
  run: async ({ orgId, now, accounting }) => {
    const any = await dbInternal.bankTransaction.findFirst({ where: { orgId }, select: { id: true } });
    if (!any) return null;
    const open = { ...paymentsToAssignWhere(orgId, accounting), kind: "REGULAR" };
    const where = { AND: [open, { bookingDate: { lt: bankDay(daysBefore(now, RECORD_DAYS)) } }] };
    const [count, oldest, overdue] = await Promise.all([
      dbInternal.bankTransaction.count({ where }),
      dbInternal.bankTransaction.findFirst({ where, orderBy: { bookingDate: "asc" }, select: { bookingDate: true } }),
      dbInternal.bankTransaction.count({ where: { AND: [open, { bookingDate: { lt: bankDay(overdueBefore(now)) } }] } }),
    ]);
    if (count === 0) return { state: "OK", count: 0, text: `Kein Umsatz ist länger als ${RECORD_DAYS} Tage offen.` };
    return {
      state: accounting.on && overdue > 0 ? "ACTION" : "HINT",
      count,
      text: `${plural(count, "Umsatz ist", "Umsätze sind")} länger als ${RECORD_DAYS} Tage offen${oldest ? `, der älteste vom ${germanDay(oldest.bookingDate)}` : ""}.`,
    };
  },
};
