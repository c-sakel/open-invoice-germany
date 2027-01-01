import { dbInternal } from "@/lib/db";
import { dayDiff, germanDay, plural } from "../dates";
import type { ControlDef } from "../types";

/** So oft sollte eine benutzte Kasse gezaehlt werden. */
export const CASH_COUNT_DAYS = 31;

export const cashCount: ControlDef = {
  key: "CASH_COUNT",
  group: "GELD",
  title: "Das gezählte Geld stimmt mit dem Kassenbuch überein",
  why: "Zähl die Kasse regelmäßig. Nur so merkst du, wenn ein Eintrag fehlt. Ein Unterschied wird beim Zählen gleich als Eintrag festgehalten.",
  rz: "GoBD Rz. 100, § 146 Abs. 1 AO",
  href: "/buchhaltung/kasse",
  action: "Kasse zählen",
  run: async ({ orgId, now, accounting }) => {
    if (!accounting.on) return null;
    const books = await dbInternal.cashBook.findMany({
      where: { orgId, archived: false, entries: { some: {} } },
      select: {
        id: true,
        name: true,
        entries: { orderBy: [{ entryDate: "desc" }, { seq: "desc" }], take: 1, select: { entryDate: true } },
        createdAt: true,
        counts: { orderBy: { countDate: "desc" }, take: 1, select: { countDate: true, differenceCents: true } },
      },
    });
    // Eine ruhende Kasse (seit der letzten Zaehlung kein Eintrag) muss niemand erneut zaehlen.
    const due = books.filter((b) => {
      const last = b.counts[0]?.countDate;
      if (!last) return dayDiff(b.createdAt, now) > CASH_COUNT_DAYS;
      return b.entries[0].entryDate > last && dayDiff(last, now) > CASH_COUNT_DAYS;
    });
    if (books.length === 0) return null;
    if (due.length === 0) {
      const last = books.flatMap((b) => b.counts.map((c) => c.countDate)).sort((a, b) => b.getTime() - a.getTime())[0];
      return { state: "OK", count: 0, text: last ? `Zuletzt gezählt am ${germanDay(last)}.` : "Die Kasse ist neu. Zähl sie zum ersten Mal innerhalb eines Monats." };
    }
    return {
      state: "HINT",
      count: due.length,
      text: `${plural(due.length, "Kasse wurde", "Kassen wurden")} seit über einem Monat nicht gezählt.`,
      details: due.map((b) => ({ text: `${b.name}: ${b.counts[0] ? `zuletzt am ${germanDay(b.counts[0].countDate)}` : "noch nie gezählt"}`, href: `/buchhaltung/kasse/${b.id}` })),
    };
  },
};
