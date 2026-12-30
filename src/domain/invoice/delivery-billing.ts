/**
 * Ein Lieferschein stammt oft aus einem Angebot oder einer Rechnung. Dieselbe Leistung darf dann nur einmal
 * berechnet werden, gleich ueber welchen der beiden Wege. Beide Pruefungen laufen in der Transaktion, die die
 * Teilrechnung anlegt oder festschreibt.
 */
import type { Prisma } from "@/generated/prisma/client";
import { lockRows } from "@/lib/db-lock";
import { formatQuantity, MILLI, roundHalfUp } from "@/lib/money";
import type { PartialSourceType } from "@/domain/invoice/billed-quantities";
import { activeQuoteInvoices, deliveryNotePartials, finalizedFinal, FINALIZED_INVOICE_STATUSES, invoiceLabel } from "@/domain/invoice/quote-billing";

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
    .map((l) => ({ description: l.description, lineId: l.sourceLineId as string, type: l.sourceType ?? note.sourceType, id: l.sourceId ?? note.sourceId }))
    .filter((l): l is typeof l & { type: "QUOTE" | "INVOICE"; id: string } => l.id != null && (l.type === "QUOTE" || l.type === "INVOICE"));
  await lockRows(tx, orgId, lines.map((l) => ({ table: l.type === "QUOTE" ? "Quote" : "Invoice", id: l.id })));

  const invoiceLineIds = lines.filter((l) => l.type === "INVOICE").map((l) => l.lineId);
  const billed = invoiceLineIds.length
    ? await tx.invoiceLine.findFirst({
        where: { id: { in: invoiceLineIds }, invoice: { orgId, status: { in: FINALIZED_INVOICE_STATUSES } } },
        select: { description: true, invoice: { select: { number: true } } },
      })
    : null;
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
export async function assertNotBilledViaDeliveryNotes(tx: Tx, orgId: string, invoiceId: string, lineIds: readonly string[], toError: ToError): Promise<void> {
  const noteLines = lineIds.length
    ? await tx.deliveryNoteLine.findMany({ where: { sourceLineId: { in: [...lineIds] }, deliveryNote: { orgId } }, select: { id: true, deliveryNoteId: true, description: true } })
    : [];
  if (noteLines.length === 0) return;
  await lockRows(tx, orgId, [{ table: "Invoice", id: invoiceId }]);
  const partials = await tx.invoice.findMany({
    where: { orgId, type: "PARTIAL", sourceType: "DELIVERY_NOTE", sourceId: { in: noteLines.map((l) => l.deliveryNoteId) }, status: { in: FINALIZED_INVOICE_STATUSES } },
    select: { number: true, sourceId: true, lines: { where: { sourceLineId: { not: null } }, select: { sourceLineId: true } } },
  });
  for (const p of partials) {
    const billedIds = p.lines.map((l) => l.sourceLineId);
    const hit = noteLines.find((l) => l.deliveryNoteId === p.sourceId && (billedIds.length === 0 || billedIds.includes(l.id)));
    if (hit) throw toError(`Position "${hit.description}" ist ueber den Lieferschein bereits mit der Teilrechnung ${p.number} berechnet.`);
  }
}

/**
 * Wirft, wenn direkte Teilrechnungen eines Angebots und Teilrechnungen aus seinen Lieferscheinen zusammen mehr als
 * das Angebot berechnen. Geprueft werden die Mengen der neu berechneten Positionen und der Gesamtwert, bewertet mit
 * den Angebotspreisen (ein abweichender Preis auf dem Lieferschein zaehlt also nicht als Mehrmenge). `invoiceId` ist
 * die neue, bereits gespeicherte Teilrechnung.
 */
export async function assertQuoteNotOverbilled(tx: Tx, orgId: string, sourceType: PartialSourceType, sourceId: string, invoiceId: string, toError: ToError): Promise<void> {
  let quoteIds = [sourceId];
  if (sourceType === "DELIVERY_NOTE") {
    const noteLines = await tx.deliveryNoteLine.findMany({ where: { deliveryNoteId: sourceId, sourceLineId: { not: null } }, select: { sourceLineId: true } });
    const quoteLines = await tx.quoteLine.findMany({ where: { id: { in: noteLines.map((l) => l.sourceLineId as string) }, quote: { orgId } }, select: { quoteId: true } });
    quoteIds = [...new Set(quoteLines.map((l) => l.quoteId))];
  }
  for (const quoteId of quoteIds) await assertOneQuote(tx, orgId, quoteId, invoiceId, toError);
}

async function assertOneQuote(tx: Tx, orgId: string, quoteId: string, invoiceId: string, toError: ToError): Promise<void> {
  const quote = await tx.quote.findFirstOrThrow({ where: { id: quoteId, orgId }, include: { lines: { where: { lineType: "ITEM" } } } });
  const viaNotes = await deliveryNotePartials(tx, orgId, quote.lines.map((l) => l.id));
  if (viaNotes.partials.length === 0) return; // nur direkte Teilrechnungen: die Pruefung je Steuersatz reicht

  const noteIds = [...new Set(viaNotes.partials.map((p) => p.sourceId))];
  const noteLines = await tx.deliveryNoteLine.findMany({ where: { deliveryNoteId: { in: noteIds } } });
  const invoices = await tx.invoice.findMany({
    where: {
      orgId,
      type: "PARTIAL",
      status: { not: "CANCELLED" },
      OR: [{ sourceType: "QUOTE", sourceId: quoteId }, { id: { in: viaNotes.partials.map((p) => p.id) } }],
    },
    select: { id: true, sourceType: true, sourceId: true, netTotalCents: true, lines: { where: { lineType: "ITEM" }, select: { sourceLineId: true, quantityMilli: true } } },
  });

  const quoteLines = new Map(quote.lines.map((l) => [l.id, l]));
  const totalCents = quote.lines.reduce((s, l) => s + l.lineNetCents, 0);
  const quantities = new Map<string, number>();
  const touched = new Set<string>();
  let valueCents = 0;
  let contributions = 0;
  const addValue = (cents: number): void => {
    valueCents += cents;
    contributions += 1;
  };
  const valueOf = (quoteLineId: string, milli: number): number => {
    const l = quoteLines.get(quoteLineId);
    return l && l.quantityMilli > 0 ? roundHalfUp((l.lineNetCents * milli) / l.quantityMilli) : 0;
  };

  for (const inv of invoices) {
    const isNote = inv.sourceType === "DELIVERY_NOTE";
    const linked = inv.lines.filter((l) => l.sourceLineId);
    for (const l of linked) {
      const quoteLineId = isNote ? viaNotes.quoteLineByNoteLine.get(l.sourceLineId as string) : (l.sourceLineId as string);
      if (!quoteLineId || !quoteLines.has(quoteLineId)) continue;
      quantities.set(quoteLineId, (quantities.get(quoteLineId) ?? 0) + l.quantityMilli);
      if (inv.id === invoiceId) touched.add(quoteLineId);
      addValue(valueOf(quoteLineId, l.quantityMilli));
    }
    if (linked.length > 0) continue;
    // Anteil in Prozent oder als Betrag: der Anteil am Beleg, bewertet mit den Angebotspreisen.
    let sourceNet = quote.netTotalCents;
    let covered = totalCents;
    if (isNote) {
      sourceNet = 0;
      covered = 0;
      for (const l of noteLines.filter((n) => n.deliveryNoteId === inv.sourceId)) {
        const quoteLine = quoteLines.get(l.sourceLineId ?? "");
        const value = quoteLine ? valueOf(quoteLine.id, l.quantityMilli) : 0;
        const samePrice = quoteLine != null && l.unitNetPriceCents === quoteLine.unitNetPriceCents && l.taxRate === quoteLine.taxRate;
        // Bei gleichem Preis erbt die Teilrechnung auch den Positionsrabatt (loadPartialSource).
        sourceNet += samePrice ? value : roundHalfUp((l.quantityMilli * (l.unitNetPriceCents ?? 0)) / MILLI);
        covered += value;
      }
    }
    if (sourceNet > 0) addValue(Math.min(covered, Number((BigInt(covered) * BigInt(inv.netTotalCents)) / BigInt(sourceNet))));
  }

  for (const id of touched) {
    const l = quoteLines.get(id)!;
    const milli = quantities.get(id) ?? 0;
    if (milli > l.quantityMilli) {
      throw toError(`Position "${l.description}" aus ${quote.number} waere mit Menge ${formatQuantity(milli)} statt ${formatQuantity(l.quantityMilli)} berechnet (Teilrechnungen direkt und ueber Lieferscheine zusammen).`);
    }
  }
  if (valueCents > totalCents + contributions) {
    throw toError(`Die Teilrechnungen zu ${quote.number}, direkt und ueber Lieferscheine zusammen (${valueCents} Cent netto), wuerden die Gesamtleistung (${totalCents} Cent netto) uebersteigen.`);
  }
}
