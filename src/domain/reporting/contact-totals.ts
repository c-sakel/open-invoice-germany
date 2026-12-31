/**
 * Umsatz, Ausgaben und offene Beträge je Kontakt in einem Zug (Kontaktliste, Kundendetailseite). Gleiche Regeln wie die
 * Umsatzreihe (`revenue.ts`), die Belege (`receipts.ts`) und die offenen Posten (`open-items.ts`), nur nach Kontakt gefiltert.
 *
 * Feste Anzahl Abfragen je Block Kontakte (`chunkIds`), nie je Kontakt eine. Beträge netto (offene Beträge brutto), je
 * Währung getrennt. Fremde oder unbekannte Ids liefern einen leeren Eintrag.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";
import { addIsoMonths } from "@/lib/iso-day";
import { byCurrency, openPayables, openReceivables } from "./open-items";
import { loadReceipts, receiptNetCents } from "./receipts";
import { signedRevenueShareCents } from "./revenue";

export interface ContactTotals {
  currency: string;
  /** Nettoumsatz gesamt bzw. in den letzten 12 Monaten (gleicher Tag im Vorjahr ausgeschlossen). */
  revenueCents: number;
  revenue12Cents: number;
  /** Ausgaben beim Lieferanten: netto, ohne Vorsteuerabzug brutto. */
  expenseCents: number;
  expense12Cents: number;
  /** Der Kunde schuldet (brutto), davon überfällig. */
  openReceivableCents: number;
  overdueReceivableCents: number;
  /** Die Firma schuldet dem Lieferanten (brutto). */
  openPayableCents: number;
}

/** Je Kontakt eine Zeile je Währung (EUR zuerst); ohne Bewegung ein leeres Feld. Jede angefragte Id steht im Ergebnis. */
export async function contactTotals(orgId: string, contactIds: readonly string[], now: Date = new Date()): Promise<Map<string, ContactTotals[]>> {
  const ids = [...new Set(contactIds)];
  const out = new Map<string, ContactTotals[]>(ids.map((id) => [id, []]));
  if (ids.length === 0) return out;
  const today = berlinDateKey(now);
  const since = addIsoMonths(today, -12);

  const invoicesOf = (customerId: { in: string[] }) =>
    dbInternal.invoice.findMany({
      where: { orgId, customerId, status: { not: "DRAFT" } },
      select: { customerId: true, issueDate: true, currency: true, type: true, netTotalCents: true, grossTotalCents: true, payableCents: true, roundingCents: true },
    });
  const [org, invoices, { receipts }, receivables, payables] = await Promise.all([
    dbInternal.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } }),
    Promise.all(chunkIds(ids).map((c) => invoicesOf({ in: c }))).then((r) => r.flat()),
    loadReceipts(orgId, null, ids),
    openReceivables(orgId, today, today, ids),
    openPayables(orgId, today, today, ids),
  ]);

  const rowOf = (contactId: string | null, currency: string): ContactTotals | null => {
    const list = contactId === null ? undefined : out.get(contactId);
    if (list === undefined) return null;
    let row = list.find((t) => t.currency === currency);
    if (row === undefined) {
      row = { currency, revenueCents: 0, revenue12Cents: 0, expenseCents: 0, expense12Cents: 0, openReceivableCents: 0, overdueReceivableCents: 0, openPayableCents: 0 };
      list.push(row);
    }
    return row;
  };
  for (const i of invoices) {
    const t = rowOf(i.customerId, i.currency);
    if (t === null) continue;
    const net = signedRevenueShareCents(i);
    t.revenueCents += net;
    if (berlinDateKey(i.issueDate) > since) t.revenue12Cents += net;
  }
  for (const r of receipts) {
    const t = rowOf(r.row.supplierContactId, r.currency!);
    if (t === null) continue;
    const net = receiptNetCents(r, org?.smallBusiness ?? false);
    t.expenseCents += net;
    if (r.dayKey! > since) t.expense12Cents += net;
  }
  for (const i of receivables.items) {
    const t = rowOf(i.contactId, i.currency);
    if (t === null) continue;
    t.openReceivableCents += i.openCents;
    if (i.overdueDays > 0) t.overdueReceivableCents += i.openCents;
  }
  for (const i of payables.items) {
    const t = rowOf(i.contactId, i.currency);
    if (t !== null) t.openPayableCents += i.openCents;
  }
  for (const list of out.values()) list.sort(byCurrency);
  return out;
}
