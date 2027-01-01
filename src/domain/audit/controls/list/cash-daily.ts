import { dbInternal } from "@/lib/db";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { cashBooksToCheck } from "@/domain/dashboard/todo";
import { dayDiff, germanDay, plural } from "../dates";
import { DETAIL_MAX, type ControlDef } from "../types";

/** So viele Tage darf zwischen dem Bargeldtag und dem Eintrag liegen. */
const LATE_DAYS = 1;

export const cashDaily: ControlDef = {
  key: "CASH_DAILY",
  group: "GELD",
  title: "Die Kasse wird jeden Tag geführt",
  why: "Bargeld gehört am selben Tag ins Kassenbuch. Spätere Einträge und ein Minus in der Kasse sind das Erste, was ein Prüfer beanstandet.",
  rz: "GoBD Rz. 48, 50, § 146 Abs. 1 AO",
  href: "/buchhaltung/kasse",
  action: "Kasse öffnen",
  onStartPage: true,
  run: async (ctx) => {
    const { orgId, now, accounting } = ctx;
    if (!accounting.on) return null;
    const used = await dbInternal.cashEntry.findFirst({ where: { orgId, cashBook: { archived: false } }, select: { id: true } });
    if (!used) return null;
    const { year, month } = berlinParts(now);
    const [stale, timeliness, recent] = await Promise.all([
      cashBooksToCheck(orgId, now),
      ctx.timeliness(),
      // Laufender und voriger Monat; Gegenbuchungen und Umsaetze aus dem Bankabgleich entstehen zu Recht spaeter.
      dbInternal.cashEntry.findMany({
        where: { orgId, createdAt: { gte: berlinMidnight(year, month - 1, 1) }, kind: { in: ["CATEGORY", "COUNT_DIFF"] }, reversedBy: { is: null }, cashBook: { archived: false } },
        select: { entryDate: true, createdAt: true },
      }),
    ]);
    const late = recent.filter((e) => dayDiff(e.entryDate, e.createdAt) > LATE_DAYS);
    const minus = timeliness.negativeCashDays.count;
    const notCurrent = stale.filter((b) => b.balanceCents >= 0).length;
    const count = minus + late.length + notCurrent;
    if (count === 0) return { state: "OK", count: 0, text: "Die Kasse ist aktuell, und kein Eintrag kam zu spät." };
    return {
      state: minus > 0 ? "ACTION" : "HINT",
      count,
      text: [
        minus > 0 ? `An ${plural(minus, "Tag war", "Tagen war")} die Kasse im Minus.` : "",
        notCurrent > 0 ? `${plural(notCurrent, "Kasse ist", "Kassen sind")} nicht auf dem Stand von heute.` : "",
        late.length > 0 ? `${plural(late.length, "Eintrag kam", "Einträge kamen")} später als am nächsten Tag.` : "",
      ]
        .filter(Boolean)
        .join(" "),
      details: [
        ...timeliness.negativeCashDays.books.flatMap((b) => b.days.map((d) => ({ text: `${b.name}: im Minus am ${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`, href: `/buchhaltung/kasse/${b.cashBookId}` }))),
        ...late.map((e) => ({ text: `Eintrag vom ${germanDay(e.entryDate)}, erfasst am ${germanDay(e.createdAt)}` })),
      ].slice(0, DETAIL_MAX),
    };
  },
};
