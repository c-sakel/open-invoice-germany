import { dbInternal } from "@/lib/db";
import { monthIndexOf, monthText, overdueMonthIndex, plural } from "../dates";
import { DETAIL_MAX, type ControlDef } from "../types";

export const monthsOpen: ControlDef = {
  key: "MONTHS_OPEN",
  group: "BUECHER",
  title: "Vergangene Monate sind abgeschlossen",
  why: "Jede Buchung ist sofort fest und lässt sich nur durch eine Gegenbuchung ändern. Der Abschluss sorgt zusätzlich dafür, dass in einen fertigen Monat nichts mehr nachgetragen wird.",
  rz: "GoBD Rz. 58 bis 60, 107 bis 112",
  href: "/buchhaltung/perioden",
  action: "Abschließen",
  run: async ({ orgId, now, accounting }) => {
    if (!accounting.on || accounting.start === null) return null;
    const first = monthIndexOf(accounting.start);
    const last = overdueMonthIndex(now);
    if (last < first) return { state: "OK", count: 0, text: "Es gibt noch keinen Monat zum Abschließen." };
    const closed = new Set((await dbInternal.accountingPeriod.findMany({ where: { orgId, status: "CLOSED" }, select: { year: true, month: true } })).map((p) => p.year * 12 + p.month - 1));
    const open: number[] = [];
    for (let i = first; i <= last; i++) if (!closed.has(i)) open.push(i);
    if (open.length === 0) return { state: "OK", count: 0, text: `Abgeschlossen bis einschließlich ${monthText(last)}.` };
    return {
      state: "HINT",
      count: open.length,
      text: `${plural(open.length, "Monat ist", "Monate sind")} noch offen, der älteste ist ${monthText(open[0])}.`,
      details: open.slice(0, DETAIL_MAX).map((i) => ({ text: monthText(i) })),
    };
  },
};
