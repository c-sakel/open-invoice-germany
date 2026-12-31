/**
 * Statusverteilung fuer Auswertungen/Grafiken (Phase 12e, Task 3, §54). Rein lesend,
 * org-scoped, reine Funktion ueber select-reduzierte Zeilen (kein DB-spezifisches
 * Aggregat — Global Constraint, siehe dashboard/summary.ts).
 *
 * Ergaenzt `dashboardSummary` um die dort fehlende PAID-Zahl (fürs Ringdiagramm) —
 * die Kacheln bleiben bei `dashboardSummary` (§1.4, kein Doppelbau).
 */
import { dbInternal } from "@/lib/db";
import { effectiveInvoiceStatus, INVOICE_STATUS_LABEL, type EffectiveInvoiceStatus } from "@/domain/invoice/status";
import { openAmountCents } from "@/domain/invoice/amounts";

export interface StatusCount {
  status: EffectiveInvoiceStatus;
  label: string;
  currency: string;
  count: number;
  openCents: number;
}

/** Status, fuer die ein offener Betrag ausgewiesen wird — PAID/CANCELLED/DRAFT bleiben bei 0. */
const OPEN_STATUSES = new Set<EffectiveInvoiceStatus>(["OPEN", "DUE", "OVERDUE", "PARTIALLY_PAID"]);

/** Rohstatus ohne zeitabhaengige Ableitung (effectiveInvoiceStatus reicht sie unveraendert durch). */
const CLOSED_STATUSES = ["DRAFT", "PAID", "CANCELLED"] as const;

/**
 * Zaehlt Rechnungen je effektivem Status und Waehrung (Betraege nie ueber Waehrungen addiert; inkl. faellig/ueberfaellig-Ableitung) und
 * summiert den offenen Betrag je Status. Reihenfolge folgt `INVOICE_STATUS_LABEL`
 * (feste Anzeige-Reihenfolge); Status mit `count === 0` entfallen (keine leeren
 * Diagrammsegmente).
 */
export async function statusCounts(orgId: string, now: Date = new Date()): Promise<StatusCount[]> {
  // Geschlossene Status (DRAFT/PAID/CANCELLED) haengen weder von dueDate noch von `now` ab:
  // reine Zaehlung in der Datenbank. Nur alle uebrigen (offenen) Rechnungen werden geladen,
  // weil ihr effektiver Status (offen/faellig/ueberfaellig) vom Stichtag abhaengt.
  const [closed, open] = await Promise.all([
    dbInternal.invoice.groupBy({ by: ["status", "currency"], where: { orgId, status: { in: [...CLOSED_STATUSES] } }, _count: { _all: true } }),
    dbInternal.invoice.findMany({
      where: { orgId, status: { notIn: [...CLOSED_STATUSES] } },
      select: { status: true, currency: true, type: true, dueDate: true, issueDate: true, grossTotalCents: true, paidAmountCents: true, payableCents: true },
    }),
  ]);

  const rows = new Map<string, StatusCount>();
  const add = (status: EffectiveInvoiceStatus, currency: string, count: number, openCents: number): void => {
    const key = `${status} ${currency}`;
    const row = rows.get(key) ?? { status, label: INVOICE_STATUS_LABEL[status], currency, count: 0, openCents: 0 };
    rows.set(key, { ...row, count: row.count + count, openCents: row.openCents + openCents });
  };
  for (const row of closed) add(row.status as EffectiveInvoiceStatus, row.currency, row._count._all, 0);
  for (const inv of open) {
    const status = effectiveInvoiceStatus(inv, now);
    add(status, inv.currency, 1, OPEN_STATUSES.has(status) ? openAmountCents(inv) : 0);
  }

  const order = Object.keys(INVOICE_STATUS_LABEL);
  return [...rows.values()].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.currency.localeCompare(b.currency));
}
