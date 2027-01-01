/**
 * Beleg hinter einer Buchung (nur Lesen, je Firma): Ziel und Beschriftung des Links zu Rechnung, Einnahme, Eingangsbeleg,
 * Anlage, Kasse oder Bank. Buchungen ohne eigenen Beleg (Handbuchung, Import) fehlen in der Karte.
 */
import type { Prisma } from "@/generated/prisma/client";
import { incomeRefs } from "@/domain/income/refs";
import { chunkIds } from "@/lib/id-filter";

type Tx = Prisma.TransactionClient;

export interface DocumentRef {
  label: string;
  href: string;
}

export interface EntryOrigin {
  id: string;
  origin: string;
  originId: string | null;
}

/** Schlüssel = Id der Buchung. */
export async function documentRefs(tx: Tx, orgId: string, entries: readonly EntryOrigin[]): Promise<Map<string, DocumentRef>> {
  const byOrigin = new Map<string, DocumentRef>();
  const idsOf = (...origins: string[]): string[][] => chunkIds(entries.flatMap((e) => (e.originId !== null && origins.includes(e.origin) ? [e.originId] : [])));
  const invoice = (id: string, number: string | null): DocumentRef => ({ label: number === null ? "Rechnung" : `Rechnung ${number}`, href: `/rechnungen/${encodeURIComponent(id)}` });
  const incoming = (id: string, number: string | null): DocumentRef => ({ label: number === null ? "Eingangsbeleg" : `Beleg ${number}`, href: `/eingang/${encodeURIComponent(id)}` });

  for (const ids of idsOf("INVOICE", "TAX_TRANSFER")) {
    for (const i of await tx.invoice.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, number: true } })) byOrigin.set(i.id, invoice(i.id, i.number));
  }
  for (const ids of idsOf("PAYMENT", "TAX_TRANSFER")) {
    for (const p of await tx.payment.findMany({ where: { id: { in: ids }, invoice: { orgId } }, select: { id: true, invoice: { select: { id: true, number: true } } } })) byOrigin.set(p.id, invoice(p.invoice.id, p.invoice.number));
  }
  for (const ids of idsOf("INCOMING")) {
    for (const i of await tx.incomingInvoice.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, number: true } })) byOrigin.set(i.id, incoming(i.id, i.number));
  }
  for (const ids of idsOf("INCOMING_PAYMENT")) {
    for (const p of await tx.incomingPayment.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, incomingInvoice: { select: { id: true, number: true } } } })) byOrigin.set(p.id, incoming(p.incomingInvoice.id, p.incomingInvoice.number));
  }
  for (const ids of idsOf("ASSET")) {
    for (const a of await tx.assetEvent.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, asset: { select: { id: true, name: true } } } })) byOrigin.set(a.id, { label: a.asset.name, href: `/buchhaltung/anlagen/${encodeURIComponent(a.asset.id)}` });
  }
  const income = entries.flatMap((e) => (e.originId !== null && ["INCOME", "INCOME_PAYMENT", "TAX_TRANSFER"].includes(e.origin) && !byOrigin.has(e.originId) ? [e.originId] : []));
  for (const [id, r] of await incomeRefs(tx, orgId, income)) byOrigin.set(id, { label: `Einnahme ${r.label}`, href: `/einnahmen/${encodeURIComponent(r.id)}` });
  for (const ids of idsOf("BANK")) {
    const rows = await tx.bankAssignment.findMany({
      where: { orgId, id: { in: ids } },
      select: { id: true, incomeId: true, incomingInvoice: { select: { id: true, number: true } } },
    });
    for (const b of rows) {
      byOrigin.set(b.id, b.incomingInvoice !== null ? incoming(b.incomingInvoice.id, b.incomingInvoice.number) : b.incomeId !== null ? { label: "Einnahme", href: `/einnahmen/${encodeURIComponent(b.incomeId)}` } : { label: "Bankumsatz", href: "/bankabgleich" });
    }
  }

  const out = new Map<string, DocumentRef>();
  for (const e of entries) {
    const ref = e.origin === "CASH" ? { label: "Kassenbuch", href: "/buchhaltung/kasse" } : e.originId === null ? undefined : byOrigin.get(e.originId);
    if (ref !== undefined) out.set(e.id, ref);
  }
  return out;
}
