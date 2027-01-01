import { dbInternal } from "@/lib/db";
import { openTaskBuckets } from "@/domain/accounting/period";
import { receiptsToBookWhere } from "@/domain/dashboard/todo";
import { monthText, overdueBefore, overdueMonthIndex, plural } from "../dates";
import type { ControlDef } from "../types";

export const bookingsLate: ControlDef = {
  key: "BOOKINGS_LATE",
  group: "BUECHER",
  title: "Alles ist bis zum Ende des Folgemonats gebucht",
  why: "Was im Januar war, muss bis Ende Februar gebucht sein. Danach gilt die Buchhaltung nicht mehr als zeitnah.",
  rz: "GoBD Rz. 50, 87",
  href: "/buchhaltung/klaeren",
  action: "Buchen",
  run: async ({ orgId, now, accounting }) => {
    if (!accounting.on) return null;
    const last = overdueMonthIndex(now);
    const [{ buckets }, receipts] = await Promise.all([
      openTaskBuckets(dbInternal, orgId),
      dbInternal.incomingInvoice.count({ where: { AND: [receiptsToBookWhere(orgId, accounting.start), { receivedAt: { lt: overdueBefore(now) } }] } }),
    ]);
    const tasks = buckets.filter((b) => b.year * 12 + b.month - 1 <= last).length;
    const count = tasks + receipts;
    if (count === 0) return { state: "OK", count: 0, text: `Bis einschließlich ${monthText(last)} ist alles gebucht.` };
    return {
      state: "ACTION",
      count,
      text: `${plural(count, "Vorgang", "Vorgänge")} bis ${monthText(last)} ${count === 1 ? "ist" : "sind"} noch nicht gebucht.`,
      details: [
        ...(tasks > 0 ? [{ text: `${plural(tasks, "Rechnung oder Zahlung wartet", "Rechnungen oder Zahlungen warten")} auf eine Angabe`, href: "/buchhaltung/klaeren" }] : []),
        ...(receipts > 0 ? [{ text: `${plural(receipts, "Beleg ist", "Belege sind")} nicht gebucht`, href: "/eingang" }] : []),
      ],
    };
  },
};
