import { dbInternal } from "@/lib/db";
import { receiptsToBookWhere, receiptsToCheckWhere } from "@/domain/dashboard/todo";
import { daysBefore, germanDay, overdueBefore, plural, RECORD_DAYS } from "../dates";
import type { ControlDef } from "../types";

export const receiptsLate: ControlDef = {
  key: "RECEIPTS_LATE",
  group: "BELEGE",
  title: "Belege werden zügig erfasst",
  why: "Belege sollen innerhalb von zehn Tagen erfasst sein. So geht nichts verloren, und der Prüfer sieht, dass du laufend Ordnung hältst.",
  rz: "GoBD Rz. 47, 50",
  href: "/eingang",
  action: "Erledigen",
  onStartPage: true,
  run: async ({ orgId, now, accounting }) => {
    const late = { receivedAt: { lt: daysBefore(now, RECORD_DAYS) } };
    const base = accounting.on ? receiptsToBookWhere(orgId, accounting.start) : receiptsToCheckWhere(orgId);
    const where = { AND: [base, late] };
    const [total, count, oldest, overdue] = await Promise.all([
      dbInternal.incomingInvoice.count({ where: { orgId } }),
      dbInternal.incomingInvoice.count({ where }),
      dbInternal.incomingInvoice.findFirst({ where, orderBy: { receivedAt: "asc" }, select: { receivedAt: true } }),
      dbInternal.incomingInvoice.count({ where: { AND: [base, { receivedAt: { lt: overdueBefore(now) } }] } }),
    ]);
    if (total === 0) return { state: "OK", count: 0, text: "Noch keine Belege im Eingang." };
    if (count === 0) return { state: "OK", count: 0, text: `Kein Beleg liegt länger als ${RECORD_DAYS} Tage.` };
    return {
      // Mit Buchhaltung meldet „rechtzeitig gebucht“ die ueberfaelligen Monate, hier bleibt es beim Hinweis.
      state: !accounting.on && overdue > 0 ? "ACTION" : "HINT",
      count,
      text: `${plural(count, "Beleg liegt", "Belege liegen")} länger als ${RECORD_DAYS} Tage${oldest ? `, der älteste seit dem ${germanDay(oldest.receivedAt)}` : ""}.`,
    };
  },
};
