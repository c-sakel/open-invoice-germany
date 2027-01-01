import { countMissingReceipts } from "@/domain/accounting/bank/receipts";
import { dayDiff, overdueBefore, plural, RECORD_DAYS } from "../dates";
import type { ControlDef } from "../types";

export const receiptsMissing: ControlDef = {
  key: "RECEIPTS_MISSING",
  group: "BELEGE",
  title: "Zu jeder Buchung gibt es einen Beleg",
  why: "Keine Buchung ohne Beleg. Fehlt die Rechnung, kann der Prüfer die Ausgabe und die Vorsteuer streichen. Ist sie wirklich weg, hilft ein Eigenbeleg.",
  rz: "GoBD Rz. 61",
  href: "/buchhaltung/belege-fehlen",
  action: "Ergänzen",
  onStartPage: true,
  run: async ({ orgId, now, accounting }) => {
    if (!accounting.on) return null;
    const [count, overdue] = await Promise.all([
      countMissingReceipts(orgId, RECORD_DAYS + 1, now),
      countMissingReceipts(orgId, dayDiff(overdueBefore(now), now) + 1, now),
    ]);
    if (count === 0) return { state: "OK", count: 0, text: `Kein Beleg fehlt seit mehr als ${RECORD_DAYS} Tagen.` };
    return { state: overdue > 0 ? "ACTION" : "HINT", count, text: `${plural(count, "Buchung ist", "Buchungen sind")} seit mehr als ${RECORD_DAYS} Tagen ohne Beleg.` };
  },
};
