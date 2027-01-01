/** Abgleich Rechnungen gegen Journal, gemeinsam fuer „genau einmal gebucht“ und „rechtzeitig gebucht“. */
import { dbInternal } from "@/lib/db";

export interface BookedInvoice {
  id: string;
  number: string | null;
  issueDate: Date | null;
}

export interface InvoiceGaps {
  total: number;
  /** Ohne Buchung und ohne offene Aufgabe. */
  missing: BookedInvoice[];
  twice: BookedInvoice[];
}

export async function invoiceGaps(orgId: string, start: Date | null): Promise<InvoiceGaps> {
  const [invoices, entries, tasks] = await Promise.all([
    dbInternal.invoice.findMany({ where: { orgId, status: { not: "DRAFT" }, number: { not: null }, ...(start ? { issueDate: { gte: start } } : {}) }, select: { id: true, number: true, issueDate: true } }),
    dbInternal.journalEntry.findMany({ where: { orgId, origin: "INVOICE", reversesEntryId: null, reversedBy: { is: null } }, select: { originId: true } }),
    dbInternal.postingTask.findMany({ where: { orgId, origin: "INVOICE" }, select: { originId: true, status: true, journalEntryId: true, resolution: true } }),
  ]);
  const active = new Map<string, number>();
  for (const e of entries) if (e.originId) active.set(e.originId, (active.get(e.originId) ?? 0) + 1);
  const task = new Map(tasks.map((t) => [t.originId, t]));
  // Von Hand gebucht oder als erledigt bestaetigt: zaehlt, solange diese Buchung nicht zurueckgenommen ist.
  const byHand = tasks.filter((t) => t.status === "POSTED" && !active.has(t.originId) && t.journalEntryId !== null).map((t) => t.journalEntryId as string);
  const reversed = new Set<string>();
  for (let i = 0; i < byHand.length; i += 500) {
    for (const r of await dbInternal.journalEntry.findMany({ where: { orgId, reversesEntryId: { in: byHand.slice(i, i + 500) } }, select: { reversesEntryId: true } })) if (r.reversesEntryId) reversed.add(r.reversesEntryId);
  }
  const missing = invoices.filter((i) => {
    if (active.has(i.id)) return false;
    const t = task.get(i.id);
    if (t === undefined) return true;
    return t.status === "POSTED" && t.journalEntryId !== null && reversed.has(t.journalEntryId);
  });
  const twice = invoices.filter((i) => (active.get(i.id) ?? 0) > 1);
  return { total: invoices.length, missing, twice };
}
