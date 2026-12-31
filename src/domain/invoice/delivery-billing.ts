/**
 * Ein Lieferschein stammt oft aus einem Angebot oder einer Rechnung. Dieselbe Leistung darf dann nur einmal
 * berechnet werden, gleich ueber welchen der beiden Wege. Beide Pruefungen laufen in der Transaktion, die die
 * Teilrechnung anlegt oder festschreibt.
 */
import type { Prisma } from "@/generated/prisma/client";
import { lockRows } from "@/lib/db-lock";
import { noteLinesOfSource } from "@/domain/delivery-note/source-lines";
import { lockQuoteChains, quotesOfNotes } from "@/domain/invoice/chain-billing";
import { activeQuoteInvoices, finalizedFinal, FINALIZED_INVOICE_STATUSES, invoiceLabel } from "@/domain/invoice/quote-billing";

type Tx = Prisma.TransactionClient;
type ToError = (message: string) => Error;

/**
 * Wirft, wenn gewaehlte Positionen eines Lieferscheins schon an ihrer Quelle berechnet sind: durch die
 * festgeschriebene Rechnung, aus der er stammt, oder weil das Angebot voll oder ueber Abschlaege berechnet wird.
 * Ohne Auswahl (`noteLineIds` leer) zaehlen alle Positionen. Sperrt die Quellen.
 */
export async function assertDeliverySourcesOpen(tx: Tx, orgId: string, noteId: string, noteLineIds: readonly string[] | undefined, toError: ToError): Promise<void> {
  const note = await tx.deliveryNote.findFirst({ where: { id: noteId, orgId }, include: { lines: { orderBy: { position: "asc" } } } });
  if (!note) return;
  const lines = note.lines
    .filter((l) => l.sourceLineId && (!noteLineIds || noteLineIds.includes(l.id)))
    .map((l) => ({ noteLineId: l.id, type: l.sourceType ?? note.sourceType, id: l.sourceId ?? note.sourceId }))
    .filter((l): l is typeof l & { type: "QUOTE" | "INVOICE"; id: string } => l.id != null && (l.type === "QUOTE" || l.type === "INVOICE"));
  // Reihenfolge wie beim Festschreiben einer Umwandlung: erst Angebote (auch hinter einer Rechnung), dann Rechnungen.
  await lockQuoteChains(tx, orgId, await quotesOfNotes(tx, orgId, [noteId]));
  await lockRows(tx, orgId, lines.filter((l) => l.type === "INVOICE").map((l) => ({ table: "Invoice", id: l.id })));

  const invoiceIds = new Set(lines.filter((l) => l.type === "INVOICE").map((l) => l.id));
  const invoiceLines = invoiceIds.size
    ? await tx.invoiceLine.findMany({
        where: { invoiceId: { in: [...invoiceIds] }, invoice: { orgId, status: { in: FINALIZED_INVOICE_STATUSES } } },
        include: { invoice: { select: { number: true } } },
        orderBy: { position: "asc" },
      })
    : [];
  const wanted = new Set(lines.map((l) => l.noteLineId));
  const hit = (await noteLinesOfSource(tx, orgId, "INVOICE", invoiceLines.map((l) => ({ ...l, docId: l.invoiceId })))).find((l) => wanted.has(l.id));
  const billed = hit && invoiceLines.find((l) => l.id === hit.sourceLineId);
  if (billed) throw toError(`Position "${billed.description}" ist bereits mit der Rechnung ${billed.invoice.number} berechnet.`);

  for (const quoteId of new Set(lines.filter((l) => l.type === "QUOTE").map((l) => l.id))) {
    const quote = await tx.quote.findFirst({ where: { id: quoteId, orgId }, select: { number: true } });
    if (!quote) continue;
    const linked = await activeQuoteInvoices(tx, orgId, quoteId);
    const full = linked.converted[0] ?? finalizedFinal(linked);
    if (full) throw toError(`Die Leistung ist ueber ${quote.number} bereits mit der Rechnung ${invoiceLabel(full)} voll berechnet.`);
    if (linked.downpayments[0]) {
      throw toError(`Zu ${quote.number} besteht die Abschlagsrechnung ${invoiceLabel(linked.downpayments[0])} — bitte ueber die Schlussrechnung abrechnen.`);
    }
  }
}

/**
 * Gegenrichtung: der Lieferschein stammt aus einem Rechnungsentwurf und wurde schon ueber eine festgeschriebene
 * Teilrechnung berechnet. Dann darf derselbe Entwurf nicht mehr festgeschrieben werden.
 */
export async function assertNotBilledViaDeliveryNotes(tx: Tx, orgId: string, invoiceId: string, toError: ToError): Promise<void> {
  const invoiceLines = await tx.invoiceLine.findMany({ where: { invoiceId, invoice: { orgId } }, orderBy: { position: "asc" } });
  const noteLines = await noteLinesOfSource(tx, orgId, "INVOICE", invoiceLines.map((l) => ({ ...l, docId: invoiceId })));
  if (noteLines.length === 0) return;
  await lockRows(tx, orgId, [{ table: "Invoice", id: invoiceId }]);
  const partials = await tx.invoice.findMany({
    where: { orgId, type: "PARTIAL", sourceType: "DELIVERY_NOTE", sourceId: { in: noteLines.map((l) => l.deliveryNoteId) }, status: { in: FINALIZED_INVOICE_STATUSES } },
    select: { number: true, sourceId: true, lines: { where: { sourceLineId: { not: null } }, select: { sourceLineId: true } } },
  });
  for (const p of partials) {
    const billedIds = p.lines.map((l) => l.sourceLineId).filter((id) => id !== p.sourceId);
    const hit = noteLines.find((l) => l.deliveryNoteId === p.sourceId && (billedIds.length === 0 || billedIds.includes(l.id)));
    if (hit) throw toError(`Position "${hit.description}" ist ueber den Lieferschein bereits mit der Teilrechnung ${p.number} berechnet.`);
  }
}
