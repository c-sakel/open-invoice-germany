/**
 * Angebot und daraus erzeugte Auftragsbestaetigungen sind dieselbe Leistung: was ueber einen Beleg dieser Kette
 * berechnet ist (Umwandlung, Teil-, Abschlags- oder Schlussrechnung, auch ueber Lieferscheine), zaehlt fuer die
 * anderen mit. Hier liegen das Laden der Kette, die Sperre (`assertChainNotOverbilled`), die Restmengen und die
 * Zahlen fuer den angezeigten Abrechnungsstand.
 *
 * Zuordnung der Positionen: die AB speichert keinen Bezug zur Angebotsposition. Sie wird ueber Artikelnummer,
 * Bezeichnung und Einheit zugeordnet, sonst ueber die Positionsnummer. Eine nicht zuordenbare Position der AB ist
 * eine Mehrleistung und darf zusaetzlich berechnet werden.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { lockRow } from "@/lib/db-lock";
import { chunkIds, collectByIdSet } from "@/lib/id-filter";
import { formatQuantity, MILLI, mulDivRoundHalfUp, roundHalfUp } from "@/lib/money";
import { noteLineSource, noteLinesOfSource } from "@/domain/delivery-note/source-lines";
import { isShareLine } from "@/domain/invoice/share-label";
import { FINALIZED_INVOICE_STATUSES, invoiceLabel } from "@/domain/invoice/quote-billing";

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

export interface ChainLine {
  id: string;
  quoteId: string;
  position: number;
  description: string;
  unit: string;
  articleNumber: string | null;
  quantityMilli: number;
  unitNetPriceCents: number;
  taxRate: number;
  lineNetCents: number;
}

const invoiceSelect = {
  id: true,
  number: true,
  type: true,
  status: true,
  sourceType: true,
  sourceId: true,
  netTotalCents: true,
  grossTotalCents: true,
  createdAt: true,
  lines: { where: { lineType: "ITEM" }, select: { sourceLineId: true, quantityMilli: true, description: true, lineNetCents: true } },
} satisfies Prisma.InvoiceSelect;
export type ChainInvoice = Prisma.InvoiceGetPayload<{ select: typeof invoiceSelect }>;

const noteLineSelect = { id: true, deliveryNoteId: true, sourceLineId: true, quantityMilli: true, unitNetPriceCents: true, taxRate: true } as const;
type NoteLine = Prisma.DeliveryNoteLineGetPayload<{ select: typeof noteLineSelect }>;

/** Ein Angebot/eine AB mit den nicht stornierten Rechnungen (auch Entwuerfen) dazu. */
export interface ChainDoc {
  id: string;
  number: string | null;
  kind: string;
  status: string;
  netTotalCents: number;
  grossTotalCents: number;
  lines: ChainLine[];
  converted: ChainInvoice[];
  finals: ChainInvoice[];
  downpayments: ChainInvoice[];
  partials: ChainInvoice[];
  /** Teilrechnungen aus Lieferscheinen dieses Belegs, je mit den Positionen des Lieferscheins. */
  notePartials: { invoice: ChainInvoice; noteLines: NoteLine[] }[];
}

/** Das Angebot zuerst, danach seine Auftragsbestaetigungen in der Reihenfolge der Anlage. */
export type QuoteChain = ChainDoc[];

const push = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

async function inChunks<T>(ids: readonly string[], run: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (const chunk of chunkIds(ids)) out.push(...(await run(chunk)));
  return out;
}

const CHAIN_REL = { fromType: "QUOTE", toType: "QUOTE", relationType: "CONVERTED_TO" } as const;

/** Angebot (Wurzel) je Beleg; ein Angebot oder eine AB ohne Angebot ist seine eigene Wurzel. */
async function rootsOf(db: Db, orgId: string, quoteIds: readonly string[]): Promise<Map<string, string>> {
  const parents = await inChunks(quoteIds, (c) => db.documentRelation.findMany({ where: { orgId, ...CHAIN_REL, toId: { in: c } }, select: { fromId: true, toId: true } }));
  const parentOf = new Map(parents.map((r) => [r.toId, r.fromId]));
  return new Map(quoteIds.map((id) => [id, parentOf.get(id) ?? id]));
}

/**
 * Sperrt Angebote samt Kette: zuerst die Wurzeln, dann die Belege selbst, je sortiert (kein Deadlock). Damit laufen
 * Abrechnungen ueber verschiedene Belege derselben Kette nacheinander. Vor dem Lesen der Rechnungen aufrufen.
 */
export async function lockQuoteChains(tx: Tx, orgId: string, quoteIds: readonly string[]): Promise<void> {
  const roots = new Set((await rootsOf(tx, orgId, [...new Set(quoteIds)])).values());
  for (const id of [...roots].sort()) await lockRow(tx, "Quote", id, orgId);
  for (const id of [...new Set(quoteIds)].filter((q) => !roots.has(q)).sort()) await lockRow(tx, "Quote", id, orgId);
}

/** Angebote/ABs, deren Positionen diese Lieferscheine liefern (auch wenn der Bezug zur Position verwaist ist). */
async function quotesOfNotes(db: Db, orgId: string, noteIds: readonly string[]): Promise<string[]> {
  const noteLines = await inChunks(noteIds, (c) =>
    db.deliveryNoteLine.findMany({
      where: { deliveryNoteId: { in: c }, sourceLineId: { not: null }, deliveryNote: { orgId } },
      select: { sourceType: true, sourceId: true, sourceLineId: true, deliveryNote: { select: { sourceType: true, sourceId: true } } },
    }));
  const quoteLines = await inChunks(noteLines.map((l) => l.sourceLineId as string), (c) =>
    db.quoteLine.findMany({ where: { id: { in: c }, quote: { orgId } }, select: { quoteId: true } }));
  const named = noteLines.map((l) => noteLineSource(l, l.deliveryNote)).flatMap((s) => (s.type === "QUOTE" && s.id ? [s.id] : []));
  return [...new Set([...quoteLines.map((l) => l.quoteId), ...named])];
}

/**
 * Laedt die Ketten zu diesen Belegen, mit `null` alle Ketten der Organisation, die eine Rechnung haben. Feste Zahl von
 * Sammelabfragen (in Bloecken), unabhaengig von der Zahl der Ketten.
 */
export async function loadQuoteChains(db: Db, orgId: string, quoteIds: readonly string[] | null): Promise<QuoteChain[]> {
  let seeds = quoteIds;
  if (seeds === null) {
    const [relations, noteInvoices] = [
      await db.documentRelation.findMany({
        where: {
          orgId,
          OR: [
            { fromType: "QUOTE", toType: "INVOICE", relationType: "CONVERTED_TO" },
            { fromType: "INVOICE", toType: "QUOTE", relationType: { in: ["PARTIAL_OF", "DOWNPAYMENT_OF", "FINAL_FOR"] } },
          ],
        },
        select: { fromType: true, fromId: true, toId: true },
      }),
      await db.invoice.findMany({ where: { orgId, type: "PARTIAL", sourceType: "DELIVERY_NOTE", status: { not: "CANCELLED" } }, select: { sourceId: true } }),
    ];
    seeds = [...new Set([...relations.map((r) => (r.fromType === "QUOTE" ? r.fromId : r.toId)), ...(await quotesOfNotes(db, orgId, noteInvoices.flatMap((i) => i.sourceId ?? [])))])];
  }

  const roots = [...new Set((await rootsOf(db, orgId, seeds)).values())];
  const children = await inChunks(roots, (c) =>
    db.documentRelation.findMany({ where: { orgId, ...CHAIN_REL, fromId: { in: c } }, select: { fromId: true, toId: true }, orderBy: { createdAt: "asc" } }));
  const childrenOf = new Map<string, string[]>();
  for (const r of children) push(childrenOf, r.fromId, r.toId);
  const allIds = [...new Set([...roots, ...children.map((r) => r.toId)])];

  const quotes = await collectByIdSet(allIds, (c) =>
    db.quote.findMany({ where: { orgId, ...c }, select: { id: true, number: true, kind: true, status: true, netTotalCents: true, grossTotalCents: true, convertedToInvoiceId: true } }));
  const lines = await inChunks(quotes.map((q) => q.id), (c) =>
    db.quoteLine.findMany({
      where: { quoteId: { in: c }, lineType: "ITEM", quote: { orgId } },
      select: { id: true, quoteId: true, position: true, description: true, unit: true, articleNumber: true, quantityMilli: true, unitNetPriceCents: true, taxRate: true, lineNetCents: true },
      orderBy: { position: "asc" },
    }));
  const linesOf = new Map<string, ChainLine[]>();
  for (const l of lines) push(linesOf, l.quoteId, l);

  // CONVERTED_TO zeigt vom Beleg auf die Rechnung, die uebrigen von der Rechnung auf den Beleg.
  const links = [
    ...(await inChunks(quotes.map((q) => q.id), (c) =>
      db.documentRelation.findMany({ where: { orgId, fromType: "QUOTE", toType: "INVOICE", relationType: "CONVERTED_TO", fromId: { in: c } }, select: { fromId: true, toId: true } })))
      .map((r) => ({ quoteId: r.fromId, invoiceId: r.toId, type: "CONVERTED_TO" })),
    ...quotes.flatMap((q) => (q.convertedToInvoiceId ? [{ quoteId: q.id, invoiceId: q.convertedToInvoiceId, type: "CONVERTED_TO" }] : [])),
    ...(await inChunks(quotes.map((q) => q.id), (c) =>
      db.documentRelation.findMany({
        where: { orgId, fromType: "INVOICE", toType: "QUOTE", relationType: { in: ["PARTIAL_OF", "DOWNPAYMENT_OF", "FINAL_FOR"] }, toId: { in: c } },
        select: { fromId: true, toId: true, relationType: true },
      })))
      .map((r) => ({ quoteId: r.toId, invoiceId: r.fromId, type: r.relationType })),
  ];

  // Lieferscheine: Position -> Quellposition; nur Lieferscheine mit Teilrechnung zaehlen.
  const sourced = new Map((await noteLinesOfSource(db, orgId, "QUOTE", lines.map((l) => ({ ...l, docId: l.quoteId })))).map((l) => [l.id, l]));
  const noteInvoices = await inChunks([...sourced.values()].map((l) => l.deliveryNoteId), (c) =>
    db.invoice.findMany({ where: { orgId, type: "PARTIAL", sourceType: "DELIVERY_NOTE", sourceId: { in: c }, status: { not: "CANCELLED" } }, select: invoiceSelect }));
  const noteLines = await inChunks(noteInvoices.map((i) => i.sourceId as string), (c) => db.deliveryNoteLine.findMany({ where: { deliveryNoteId: { in: c } }, select: noteLineSelect }));
  const quoteOfLine = new Map(lines.map((l) => [l.id, l.quoteId]));
  const noteLinesOf = new Map<string, NoteLine[]>();
  for (const l of noteLines) push(noteLinesOf, l.deliveryNoteId, { ...l, sourceLineId: sourced.get(l.id)?.sourceLineId ?? l.sourceLineId });
  const notePartialsOf = new Map<string, ChainDoc["notePartials"]>();
  for (const invoice of noteInvoices) {
    const own = noteLinesOf.get(invoice.sourceId as string) ?? [];
    for (const quoteId of new Set(own.flatMap((l) => quoteOfLine.get(l.sourceLineId ?? "") ?? []))) push(notePartialsOf, quoteId, { invoice, noteLines: own });
  }

  const invoices = new Map((await collectByIdSet([...new Set(links.map((l) => l.invoiceId))], (c) =>
    db.invoice.findMany({ where: { orgId, status: { not: "CANCELLED" }, ...c }, select: invoiceSelect }))).map((i) => [i.id, i]));
  const linkedOf = new Map<string, Map<string, ChainInvoice>>();
  for (const l of links) {
    const invoice = invoices.get(l.invoiceId);
    if (!invoice) continue;
    const key = `${l.type}:${l.quoteId}`;
    const map = linkedOf.get(key) ?? new Map<string, ChainInvoice>();
    map.set(invoice.id, invoice);
    linkedOf.set(key, map);
  }
  const linked = (type: string, quoteId: string): ChainInvoice[] =>
    [...(linkedOf.get(`${type}:${quoteId}`)?.values() ?? [])].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  const docs = new Map(quotes.map((q): [string, ChainDoc] => [q.id, {
    id: q.id,
    number: q.number,
    kind: q.kind,
    status: q.status,
    netTotalCents: q.netTotalCents,
    grossTotalCents: q.grossTotalCents,
    lines: linesOf.get(q.id) ?? [],
    converted: linked("CONVERTED_TO", q.id),
    finals: linked("FINAL_FOR", q.id),
    downpayments: linked("DOWNPAYMENT_OF", q.id),
    partials: linked("PARTIAL_OF", q.id),
    notePartials: notePartialsOf.get(q.id) ?? [],
  }]));
  return roots.map((id) => [id, ...(childrenOf.get(id) ?? [])].flatMap((d) => docs.get(d) ?? [])).filter((chain) => chain.length > 0);
}

/** Eine Leistung der Kette: groesste Menge, die einer der Belege nennt, und ihr Wert. */
interface Service {
  description: string;
  quantityMilli: number;
  netCents: number;
}

interface ServiceMap {
  /** Position (Angebot/AB) -> Leistung. */
  of: Map<string, Service>;
  totalCents: number;
}

/** Leistungen eines einzelnen Belegs. */
function ownServices(doc: ChainDoc): ServiceMap {
  const of = new Map(doc.lines.map((l): [string, Service] => [l.id, { description: l.description, quantityMilli: l.quantityMilli, netCents: l.lineNetCents }]));
  return { of, totalCents: doc.lines.reduce((s, l) => s + l.lineNetCents, 0) };
}

/** Leistungen der Kette: jede Position der AB wird ihrer Angebotsposition zugeordnet oder zaehlt als Mehrleistung. */
function chainServices(chain: QuoteChain, isRelevant: (doc: ChainDoc) => boolean): ServiceMap {
  const [root, ...confirmations] = chain;
  const services = root.lines.map((line) => ({ line, service: { description: line.description, quantityMilli: line.quantityMilli, netCents: line.lineNetCents } as Service }));
  const of = new Map<string, Service>(services.map((s) => [s.line.id, s.service]));
  const all = services.map((s) => s.service);
  const same = (a: string | null, b: string | null): boolean => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
  const rules: ((a: ChainLine, b: ChainLine) => boolean)[] = [
    (a, b) => same(a.description, b.description) && same(a.articleNumber, b.articleNumber) && a.unit === b.unit && a.unitNetPriceCents === b.unitNetPriceCents && a.quantityMilli === b.quantityMilli,
    (a, b) => same(a.description, b.description) && a.unit === b.unit,
    (a, b) => !!a.articleNumber && same(a.articleNumber, b.articleNumber) && a.unit === b.unit,
    // Nur die Bezeichnung geaendert: gleiche Stelle im Beleg und gleicher Preis oder gleiche Menge.
    (a, b) => a.position === b.position && a.unit === b.unit && a.taxRate === b.taxRate && (a.unitNetPriceCents === b.unitNetPriceCents || a.quantityMilli === b.quantityMilli),
  ];
  for (const doc of confirmations) {
    if (!isRelevant(doc)) continue;
    const free = new Set(services);
    const open = new Set(doc.lines);
    for (const matches of rules) {
      for (const line of open) {
        const hit = [...free].find((s) => matches(s.line, line));
        if (!hit) continue;
        free.delete(hit);
        open.delete(line);
        of.set(line.id, hit.service);
        if (line.quantityMilli > hit.service.quantityMilli) {
          hit.service.netCents = hit.service.quantityMilli > 0 ? roundHalfUp((hit.service.netCents * line.quantityMilli) / hit.service.quantityMilli) : line.lineNetCents;
          hit.service.quantityMilli = line.quantityMilli;
        }
      }
    }
    for (const line of open) {
      const service = { description: line.description, quantityMilli: line.quantityMilli, netCents: line.lineNetCents };
      of.set(line.id, service);
      all.push(service);
    }
  }
  return { of, totalCents: all.reduce((s, x) => s + x.netCents, 0) };
}

/** Was eine Rechnung (bei Umwandlung/Abschlag/Schlussrechnung: alle zusammen) von einem Beleg der Kette berechnet. */
interface Claim {
  doc: ChainDoc;
  kind: "FULL" | "DOWNPAYMENT" | "PARTIAL";
  invoices: ChainInvoice[];
  items: { lineId: string; quantityMilli: number }[];
  /** Anteil in Prozent/als Betrag statt Mengen: `netCents` von `ofCents`, bezogen auf `items`. */
  share: { netCents: number; ofCents: number } | null;
}

/** Netto des berechneten Anteils; von Hand ergaenzte Positionen einer Anteils-Rechnung gehoeren nicht zum Angebot. */
function shareNetCents(invoice: ChainInvoice): number {
  const own = invoice.lines.filter((l) => isShareLine(l.description));
  return own.length > 0 && own.length < invoice.lines.length ? own.reduce((s, l) => s + l.lineNetCents, 0) : invoice.netTotalCents;
}

function claimsOf(doc: ChainDoc, counts: (i: ChainInvoice) => boolean): Claim[] {
  const claims: Claim[] = [];
  const ownLines = new Map(doc.lines.map((l) => [l.id, l]));
  const everything = doc.lines.map((l) => ({ lineId: l.id, quantityMilli: l.quantityMilli }));
  // Abschlaege reservieren die ganze Leistung: die Schlussrechnung berechnet sie vollstaendig und zieht sie ab.
  const full = [...doc.converted, ...doc.finals].filter(counts);
  const downpayments = doc.downpayments.filter(counts);
  if (full.length + downpayments.length > 0) {
    claims.push({ doc, kind: full.length > 0 ? "FULL" : "DOWNPAYMENT", invoices: full.length > 0 ? full : downpayments, items: everything, share: null });
  }
  for (const invoice of doc.partials.filter(counts)) {
    const items = invoice.lines.flatMap((l) => (l.sourceLineId && ownLines.has(l.sourceLineId) ? [{ lineId: l.sourceLineId, quantityMilli: l.quantityMilli }] : []));
    claims.push({ doc, kind: "PARTIAL", invoices: [invoice], items: items.length > 0 ? items : everything, share: items.length > 0 ? null : { netCents: shareNetCents(invoice), ofCents: doc.netTotalCents } });
  }
  for (const { invoice, noteLines } of doc.notePartials.filter((p) => counts(p.invoice))) {
    const noteLineById = new Map(noteLines.map((l) => [l.id, l]));
    const billed = invoice.lines.filter((l) => l.sourceLineId);
    if (billed.length > 0) {
      const items = billed.flatMap((l) => {
        const lineId = noteLineById.get(l.sourceLineId as string)?.sourceLineId;
        return lineId && ownLines.has(lineId) ? [{ lineId, quantityMilli: l.quantityMilli }] : [];
      });
      if (items.length > 0) claims.push({ doc, kind: "PARTIAL", invoices: [invoice], items, share: null });
      continue;
    }
    // Anteil am Lieferschein, bewertet mit den Angebotspreisen. Bei gleichem Preis erbt die Teilrechnung auch den
    // Positionsrabatt (loadPartialSource).
    let ofCents = 0;
    const items: Claim["items"] = [];
    for (const l of noteLines) {
      const quoteLine = ownLines.get(l.sourceLineId ?? "");
      if (quoteLine) items.push({ lineId: quoteLine.id, quantityMilli: l.quantityMilli });
      const samePrice = quoteLine != null && l.unitNetPriceCents === quoteLine.unitNetPriceCents && l.taxRate === quoteLine.taxRate;
      ofCents += samePrice ? valueOf(quoteLine, l.quantityMilli) : roundHalfUp((l.quantityMilli * (l.unitNetPriceCents ?? 0)) / MILLI);
    }
    claims.push({ doc, kind: "PARTIAL", invoices: [invoice], items, share: { netCents: Math.min(shareNetCents(invoice), ofCents), ofCents } });
  }
  return claims;
}

function valueOf(service: { quantityMilli: number; netCents: number } | { quantityMilli: number; lineNetCents: number }, quantityMilli: number): number {
  const net = "netCents" in service ? service.netCents : service.lineNetCents;
  return service.quantityMilli > 0 ? roundHalfUp((net * quantityMilli) / service.quantityMilli) : 0;
}

const portion = (value: number, share: NonNullable<Claim["share"]>): number =>
  share.ofCents > 0 ? Number((BigInt(value) * BigInt(share.netCents)) / BigInt(share.ofCents)) : 0;

/** Belegte Menge je Leistung (nur Positions-/Mengenrechnungen) und belegter Gesamtwert. */
function usage(claims: readonly Claim[], services: ServiceMap) {
  const milli = new Map<Service, number>();
  let valueCents = 0;
  let contributions = 0;
  for (const c of claims) {
    let claimed = 0;
    for (const item of c.items) {
      const service = services.of.get(item.lineId);
      if (!service) continue;
      claimed += valueOf(service, item.quantityMilli);
      if (c.share) continue;
      milli.set(service, (milli.get(service) ?? 0) + item.quantityMilli);
      contributions += 1;
    }
    if (c.share) contributions += 1;
    valueCents += c.share ? portion(claimed, c.share) : claimed;
  }
  return { milli, valueCents, contributions };
}

/** Erste Ueberschreitung durch `mine`, oder null. Je Beitrag ist 1 Cent Rundung erlaubt. */
function overrun(claims: readonly Claim[], mine: Claim, services: ServiceMap): { service: Service; milli: number } | { valueCents: number } | null {
  const u = usage(claims, services);
  if (!mine.share) {
    for (const item of mine.items) {
      const service = services.of.get(item.lineId);
      const milli = service ? (u.milli.get(service) ?? 0) : 0;
      if (service && milli > service.quantityMilli) return { service, milli };
    }
  }
  return u.valueCents > services.totalCents + u.contributions ? { valueCents: u.valueCents } : null;
}

/**
 * Positionen, fuer die diese Teilrechnung mehr verlangt als vereinbart: Netto der verknuepften Positionen nach Belegrabatt
 * und -aufschlag gegen den Wert derselben Menge im Beleg. Ein im Lieferschein gesetzter hoeherer Preis gilt als vereinbart.
 */
function priceExcess(doc: ChainDoc, invoiceId: string): { names: string[]; billedCents: number; agreedCents: number } | null {
  const note = doc.notePartials.find((p) => p.invoice.id === invoiceId);
  const invoice = note?.invoice ?? doc.partials.find((i) => i.id === invoiceId);
  if (!invoice) return null;
  const ownLines = new Map(doc.lines.map((l) => [l.id, l]));
  const noteLines = new Map((note?.noteLines ?? []).map((l) => [l.id, l]));
  const adjusted = (cents: number, netTotalCents: number, lineTotalCents: number): number =>
    lineTotalCents > 0 ? mulDivRoundHalfUp(cents, netTotalCents, lineTotalCents) : cents;
  const invoiceLineTotal = invoice.lines.reduce((s, l) => s + l.lineNetCents, 0);
  const docLineTotal = doc.lines.reduce((s, l) => s + l.lineNetCents, 0);
  const rows = invoice.lines.flatMap((l) => {
    const noteLine = noteLines.get(l.sourceLineId ?? "");
    const line = ownLines.get((note ? noteLine?.sourceLineId : l.sourceLineId) ?? "");
    if (!line) return [];
    const agreed = adjusted(valueOf(line, l.quantityMilli), note ? docLineTotal : doc.netTotalCents, docLineTotal);
    const viaNote = roundHalfUp((l.quantityMilli * (noteLine?.unitNetPriceCents ?? 0)) / MILLI);
    return [{ name: line.description, billedCents: adjusted(l.lineNetCents, invoice.netTotalCents, invoiceLineTotal), agreedCents: Math.max(agreed, viaNote) }];
  });
  const billedCents = rows.reduce((s, r) => s + r.billedCents, 0);
  const agreedCents = rows.reduce((s, r) => s + r.agreedCents, 0);
  // Je Position 1 Cent Rundung aus Menge und Belegrabatt.
  if (billedCents <= agreedCents + 2 * rows.length) return null;
  return { names: rows.filter((r) => r.billedCents > r.agreedCents).map((r) => r.name), billedCents, agreedCents };
}

const docLabel = (d: ChainDoc): string => d.number ?? (d.kind === "AUFTRAGSBESTAETIGUNG" ? "Auftragsbestaetigung (Entwurf)" : "Angebot (Entwurf)");
const KIND_LABEL: Record<string, string> = { PARTIAL: "Teilrechnung", DOWNPAYMENT: "Abschlagsrechnung", FINAL: "Schlussrechnung" };
const invoiceText = (i: ChainInvoice): string => `${KIND_LABEL[i.type] ?? "Rechnung"} ${invoiceLabel(i)}`;

function conflictMessage(others: readonly Claim[], chain: QuoteChain): string {
  const docs = [...new Set(others.map((c) => c.doc))];
  const parts = docs.map((d) => `zu ${docLabel(d)} mit ${[...new Set(others.filter((c) => c.doc === d).flatMap((c) => c.invoices).map(invoiceText))].join(", ")}`);
  const together = chain.map(docLabel).join(" und ");
  const downpayment = others.find((c) => c.kind === "DOWNPAYMENT");
  const hint = downpayment
    ? `Bitte den Rest ueber die Schlussrechnung zu ${docLabel(downpayment.doc)} abrechnen.`
    : others.every((c) => c.kind === "PARTIAL")
      ? "Offen ist nur noch der Rest; bitte als Teilrechnung abrechnen."
      : "Fuer eine neue Berechnung zuerst diese Rechnung stornieren.";
  return `Diese Leistung ist bereits berechnet: ${parts.join("; ")}. ${together} gehoeren zusammen und werden nur einmal berechnet. ${hint}`;
}

/**
 * Wirft, wenn die (bereits gespeicherte und verknuepfte) Rechnung `invoiceId` zusammen mit den uebrigen Rechnungen
 * der Kette mehr berechnet als Angebot und ABs nennen. Beim Anlegen zaehlen auch Entwuerfe, beim Festschreiben
 * (`finalizedOnly`) nur festgeschriebene Rechnungen: von zwei widerspruechlichen Entwuerfen bleibt einer moeglich.
 * Bewertet wird mit den Angebotspreisen. Eine Teilrechnung, deren Entwurf von Hand verteuert wurde (Preis, Rabatt,
 * Aufschlag), wird beim Festschreiben abgelehnt; eine frei ergaenzte Position ist eine bewusste Mehrleistung.
 */
export async function assertChainNotOverbilled(
  tx: Tx,
  orgId: string,
  quoteIds: readonly string[],
  invoiceId: string,
  toError: (message: string) => Error,
  opts: { finalizedOnly?: boolean } = {},
): Promise<void> {
  if (quoteIds.length === 0) return;
  const counts = (i: ChainInvoice): boolean => i.id === invoiceId || !opts.finalizedOnly || FINALIZED_INVOICE_STATUSES.includes(i.status);
  const isMine = (i: ChainInvoice): boolean => i.id === invoiceId;
  for (const chain of await loadQuoteChains(tx, orgId, quoteIds)) {
    const claims = chain.flatMap((d) => claimsOf(d, counts));
    for (const doc of chain) {
      const own = claims.filter((c) => c.doc === doc);
      const mine = own.find((c) => c.invoices.some(isMine)) ?? (doc.downpayments.some(isMine) ? own.find((c) => c.kind !== "PARTIAL") : undefined);
      if (!mine) continue;

      const ownOverrun = overrun(own, mine, ownServices(doc));
      if (ownOverrun) {
        const others = own.filter((c) => c !== mine);
        if (mine.kind !== "PARTIAL" || others.some((c) => c.kind !== "PARTIAL")) throw toError(conflictMessage(others, [doc]));
        if ("service" in ownOverrun) {
          const { service, milli } = ownOverrun;
          throw toError(`Position "${service.description}" aus ${docLabel(doc)} waere mit Menge ${formatQuantity(milli)} statt ${formatQuantity(service.quantityMilli)} berechnet (alle Teilrechnungen direkt und ueber Lieferscheine zusammen).`);
        }
        throw toError(`Die Teilrechnungen zu ${docLabel(doc)}, direkt und ueber Lieferscheine zusammen (${ownOverrun.valueCents} Cent netto), wuerden die Gesamtleistung (${ownServices(doc).totalCents} Cent netto) uebersteigen.`);
      }

      const price = opts.finalizedOnly ? priceExcess(doc, invoiceId) : null;
      if (price) {
        throw toError(
          `Fuer "${price.names.join('", "')}" aus ${docLabel(doc)} wuerde mehr berechnet als dort vereinbart (${price.billedCents} statt ${price.agreedCents} Cent netto). Eine Mehrleistung bitte als zusaetzliche Position eintragen.`,
        );
      }

      const others = claims.filter((c) => c.doc !== doc);
      if (others.length === 0) continue;
      const services = chainServices(chain, (d) => d === doc || claims.some((c) => c.doc === d) || (d.status !== "CANCELLED" && d.status !== "REJECTED"));
      const chainOverrun = overrun(claims, mine, services);
      if (!chainOverrun) continue;
      const hit = "service" in chainOverrun ? others.filter((c) => c.share || c.items.some((i) => services.of.get(i.lineId) === chainOverrun.service)) : others;
      throw toError(conflictMessage(hit.length > 0 ? hit : others, chain));
    }
  }
}

/** Angebote/ABs, zu denen eine Rechnung gehoert: direkt, aus der Umwandlung oder ueber einen Lieferschein. */
export async function quotesOfInvoice(db: Db, orgId: string, invoice: { id: string; type: string; sourceType: string | null; sourceId: string | null }): Promise<string[]> {
  if (invoice.type === "INVOICE") {
    const relations = await db.documentRelation.findMany({ where: { orgId, fromType: "QUOTE", toType: "INVOICE", relationType: "CONVERTED_TO", toId: invoice.id }, select: { fromId: true } });
    return relations.map((r) => r.fromId);
  }
  if (!["PARTIAL", "DOWNPAYMENT", "FINAL"].includes(invoice.type) || !invoice.sourceId) return [];
  if (invoice.sourceType !== "DELIVERY_NOTE") return [invoice.sourceId];
  return quotesOfNotes(db, orgId, [invoice.sourceId]);
}

/** Was von einem Beleg der Kette berechnet ist, mit dem Anteil der uebrigen Belege. */
export interface ChainUsage {
  doc: ChainDoc;
  /** Je Position berechnete Menge (Positions-/Mengenrechnungen aller Wege), so dass Menge minus Wert der Rest ist. */
  billedMilli: Map<string, number>;
  /** Berechneter Anteil 0..1000 aus Sicht dieses Belegs; Abschlaege mit ihrem Betrag. */
  billedPermille: number;
  /** Uebrige Belege der Kette mit Rechnungen zu Leistungen dieses Belegs. */
  others: { id: string; number: string | null; kind: string; invoices: { id: string; number: string | null }[] }[];
}

export function chainUsage(chain: QuoteChain, quoteId: string): ChainUsage | null {
  const doc = chain.find((d) => d.id === quoteId);
  if (!doc) return null;
  const all = (): boolean => true;
  const claims = chain.flatMap((d) => claimsOf(d, all));
  const services = chainServices(chain, (d) => d === doc || claims.some((c) => c.doc === d) || (d.status !== "CANCELLED" && d.status !== "REJECTED"));

  // Mengen je Leistung: genau (Positionen) und einschliesslich der Anteile (fuer den Prozentwert).
  const exact = { own: new Map<Service, number>(), all: new Map<Service, number>() };
  const spread = new Map<Service, number>();
  const add = (map: Map<Service, number>, service: Service, milli: number): void => void map.set(service, (map.get(service) ?? 0) + milli);
  for (const c of claims) {
    // Die Anzeige zaehlt Abschlaege mit ihrem Betrag, nicht mit der ganzen (reservierten) Leistung.
    const share = c.share ?? (c.kind === "DOWNPAYMENT" ? { netCents: c.invoices.reduce((s, i) => s + i.netTotalCents, 0), ofCents: c.doc.netTotalCents } : null);
    for (const item of c.items) {
      const service = services.of.get(item.lineId);
      if (!service) continue;
      add(spread, service, share ? portion(item.quantityMilli, share) : item.quantityMilli);
      if (share || c.kind !== "PARTIAL") continue;
      add(exact.all, service, item.quantityMilli);
      if (c.doc === doc) add(exact.own, service, item.quantityMilli);
    }
  }
  /** Von dieser Position belegt: was die uebrigen Belege offen lassen, steht ihr noch zu. */
  const taken = (line: ChainLine, used: number): number => {
    const spare = (services.of.get(line.id)?.quantityMilli ?? line.quantityMilli) - line.quantityMilli;
    return Math.max(0, used - spare);
  };

  const billedMilli = new Map<string, number>();
  let value = 0;
  for (const line of doc.lines) {
    const service = services.of.get(line.id);
    if (!service) continue;
    const billed = Math.max(exact.own.get(service) ?? 0, taken(line, exact.all.get(service) ?? 0));
    if (billed > 0) billedMilli.set(line.id, billed);
    value += valueOf(line, Math.min(line.quantityMilli, taken(line, spread.get(service) ?? 0)));
  }
  const totalCents = doc.lines.reduce((s, l) => s + l.lineNetCents, 0);

  const ownServiceSet = new Set(doc.lines.map((l) => services.of.get(l.id)));
  const others = chain.flatMap((d) => {
    if (d === doc) return [];
    const hits = claims.filter((c) => c.doc === d && c.items.some((i) => ownServiceSet.has(services.of.get(i.lineId))));
    const invoices = [...new Map(hits.flatMap((c) => c.invoices).map((i) => [i.id, { id: i.id, number: i.number }])).values()];
    return invoices.length > 0 ? [{ id: d.id, number: d.number, kind: d.kind, invoices }] : [];
  });
  return { doc, billedMilli, billedPermille: totalCents > 0 ? Math.min(1000, Math.round((value * 1000) / totalCents)) : 0, others };
}
