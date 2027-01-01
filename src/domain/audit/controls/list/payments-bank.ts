import { dbInternal } from "@/lib/db";
import { daysBefore, germanDay, plural, RECORD_DAYS } from "../dates";
import { DETAIL_MAX, type ControlDef } from "../types";

/** So viele Tage darf der Umsatz auf dem Konto vom eingetragenen Zahltag abweichen. */
const TOLERANCE_MS = 5 * 86_400_000;

/**
 * Eingetragene Zahlungen per Ueberweisung oder Lastschrift, zu denen es keinen Bankumsatz gibt. Nur fuer den Zeitraum, in dem
 * Kontoauszuege vorliegen; Skonto, zurueckgenommene Zahlungen und Zahlungen von Zahlungsanbietern zaehlen nicht.
 */
export const paymentsBank: ControlDef = {
  key: "PAYMENTS_BANK",
  group: "GELD",
  title: "Eingetragene Zahlungen stehen auch auf dem Konto",
  why: "Hast du eine Zahlung von Hand eingetragen, sollte sie auf dem Kontoauszug stehen. Fehlt sie dort, war es vielleicht ein Irrtum oder sie kam auf einem anderen Weg.",
  rz: "GoBD Rz. 36 bis 44, 100",
  href: "/bankabgleich",
  action: "Abgleichen",
  run: async ({ orgId, now, accounting }) => {
    const range = await dbInternal.bankTransaction.aggregate({ where: { orgId, kind: "REGULAR", direction: "CRDT" }, _min: { bookingDate: true }, _max: { bookingDate: true } });
    if (!range._min.bookingDate || !range._max.bookingDate) return null;
    const from = Math.max(range._min.bookingDate.getTime() + TOLERANCE_MS, accounting.start?.getTime() ?? 0);
    const to = Math.min(range._max.bookingDate.getTime() - TOLERANCE_MS, daysBefore(now, RECORD_DAYS).getTime());
    if (from >= to) return null;
    const payments = await dbInternal.payment.findMany({
      where: { invoice: { orgId }, kind: "PAYMENT", isSkonto: false, provider: null, amountCents: { gt: 0 }, method: { in: ["TRANSFER", "SEPA"] }, paidAt: { gte: new Date(from), lt: new Date(to) } },
      select: { id: true, paidAt: true, invoiceId: true, invoice: { select: { number: true } }, bankMatch: { select: { id: true } } },
      orderBy: { paidAt: "asc" },
    });
    if (payments.length === 0) return { state: "OK", count: 0, text: "Keine von Hand eingetragene Zahlung im Zeitraum deiner Kontoauszüge." };
    const [reversals, recorded] = await Promise.all([
      dbInternal.payment.findMany({ where: { invoice: { orgId }, kind: "REVERSAL", reversesPaymentId: { not: null } }, select: { reversesPaymentId: true } }),
      dbInternal.bankAssignment.findMany({ where: { orgId, kind: "ASSIGN", recordedKey: { startsWith: "payment:" }, undoneBy: { is: null } }, select: { recordedKey: true } }),
    ]);
    const done = new Set([...reversals.map((r) => r.reversesPaymentId), ...recorded.map((r) => r.recordedKey?.slice("payment:".length))]);
    const open = payments.filter((p) => p.bankMatch === null && !done.has(p.id));
    if (open.length === 0) return { state: "OK", count: 0, text: `${plural(payments.length, "Zahlung", "Zahlungen")} mit dem Konto verglichen, alle gefunden.` };
    return {
      state: "HINT",
      count: open.length,
      text: `${plural(open.length, "eingetragene Zahlung hat", "eingetragene Zahlungen haben")} keinen Umsatz auf dem Konto.`,
      details: open.slice(0, DETAIL_MAX).map((p) => ({ text: `Rechnung ${p.invoice.number ?? ""}, Zahlung vom ${germanDay(p.paidAt)}`, href: `/rechnungen/${p.invoiceId}` })),
    };
  },
};
