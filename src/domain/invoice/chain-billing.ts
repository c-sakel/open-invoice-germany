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
import { allocateProportional } from "@/lib/pricing/allocate";
import { rateKey } from "@/lib/pricing/credit";
import type { TaxBreakdownEntry } from "@/lib/tax";
import { formatTaxPercent } from "@/lib/tax-rate";
import { noteLineSource, noteLinesOfSource } from "@/domain/delivery-note/source-lines";
import { isShareLine } from "@/domain/invoice/share-label";
import { effectiveDownpayments, FINALIZED_INVOICE_STATUSES, invoiceLabel, quoteTotals } from "@/domain/invoice/quote-billing";

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

const lineSelect = {
  id: true, position: true, description: true, unit: true, articleNumber: true, quantityMilli: true, unitNetPriceCents: true, taxRate: true, taxCategory: true, lineNetCents: true,
} as const;

export interface ChainLine extends Prisma.QuoteLineGetPayload<{ select: typeof lineSelect }> {
  quoteId: string;
  /** Steuersatz (`rateKey`) und Netto nach Belegrabatt/-aufschlag; die Positionen eines Satzes ergeben genau dessen Netto. */
  key: string;
  agreedCents: number;
}

const invoiceSelect = {
  id: true,
  number: true,
  type: true,
  status: true,
  sourceId: true,
  netTotalCents: true,
  grossTotalCents: true,
  taxBreakdownJson: true,
  createdAt: true,
  lines: { where: { lineType: "ITEM" }, select: { ...lineSelect, sourceLineId: true }, orderBy: { position: "asc" } },
} satisfies Prisma.InvoiceSelect;
type InvoiceRow = Prisma.InvoiceGetPayload<{ select: typeof invoiceSelect }>;
/** `share`: Anteil am ganzen Beleg (Prozent/Betrag) statt einer Quellposition. */
export type ChainInvoice = Omit<InvoiceRow, "lines"> & { lines: (InvoiceRow["lines"][number] & { share: boolean })[] };

/**
 * Abschlaege sind immer Anteile. Umbenannte Anteile einer Teilrechnung verweisen auf den ganzen Quellbeleg
 * (`updateDraftInvoice`), sonst entscheidet der Text; aeltere ohne beides: alle Positionen.
 */
const withShares = (i: InvoiceRow): ChainInvoice => {
  const marked = (l: { sourceLineId: string | null }): boolean => l.sourceLineId !== null && l.sourceLineId === i.sourceId;
  const all = i.type === "DOWNPAYMENT" || (i.type === "PARTIAL" && !i.lines.some((l) => l.sourceLineId || isShareLine(l.description)));
  return { ...i, lines: i.lines.map((l) => ({ ...l, sourceLineId: marked(l) ? null : l.sourceLineId, share: all || marked(l) || (!l.sourceLineId && isShareLine(l.description)) })) };
};

const noteLineSelect = { id: true, deliveryNoteId: true, quantityMilli: true, unitNetPriceCents: true, taxRate: true } as const;
/**
 * `sourceLineId`: Position des Angebots/der AB, auch wenn der Lieferschein aus einer Rechnung der Kette stammt; die Id
 * des Angebots/der AB selbst, wenn dort nur ein Anteil stand ("Teilleistung 30 % zu ...").
 */
type NoteLine = Prisma.DeliveryNoteLineGetPayload<{ select: typeof noteLineSelect }> & { sourceLineId: string | null };

/** Teilrechnung aus einem Lieferschein; `viaInvoiceId`: der Lieferschein stammt aus dieser Rechnung der Kette. */
export interface NotePartial {
  invoice: ChainInvoice;
  noteLines: NoteLine[];
  viaInvoiceId: string | null;
}

/** Ein Angebot/eine AB mit den nicht stornierten Rechnungen (auch Entwuerfen) dazu. */
export interface ChainDoc {
  id: string;
  number: string | null;
  kind: string;
  status: string;
  grossTotalCents: number;
  lines: ChainLine[];
  converted: ChainInvoice[];
  finals: ChainInvoice[];
  downpayments: ChainInvoice[];
  partials: ChainInvoice[];
  /** Teilrechnungen aus Lieferscheinen dieses Belegs oder seiner (auch stornierten) Rechnungen. */
  notePartials: NotePartial[];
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

/** Angebote/ABs, deren Leistung diese Lieferscheine liefern, auch ueber eine (stornierte) Rechnung dazwischen. */
export async function quotesOfNotes(db: Db, orgId: string, noteIds: readonly string[], seen: Set<string> = new Set()): Promise<string[]> {
  const noteLines = await inChunks(noteIds, (c) =>
    db.deliveryNoteLine.findMany({
      where: { deliveryNoteId: { in: c }, sourceLineId: { not: null }, deliveryNote: { orgId } },
      select: { sourceType: true, sourceId: true, sourceLineId: true, deliveryNote: { select: { sourceType: true, sourceId: true } } },
    }));
  const quoteLines = await inChunks(noteLines.map((l) => l.sourceLineId as string), (c) =>
    db.quoteLine.findMany({ where: { id: { in: c }, quote: { orgId } }, select: { quoteId: true } }));
  const sources = noteLines.map((l) => noteLineSource(l, l.deliveryNote));
  const named = (type: string): string[] => sources.flatMap((s) => (s.type === type && s.id ? [s.id] : []));
  return [...new Set([...quoteLines.map((l) => l.quoteId), ...named("QUOTE"), ...(await quotesOfInvoices(db, orgId, named("INVOICE"), seen))])];
}

const FROM_INVOICE = { fromType: "INVOICE", toType: "QUOTE", relationType: { in: ["PARTIAL_OF", "DOWNPAYMENT_OF", "FINAL_FOR"] } } satisfies Prisma.DocumentRelationWhereInput;
const TO_INVOICE = { fromType: "QUOTE", toType: "INVOICE", relationType: "CONVERTED_TO" } satisfies Prisma.DocumentRelationWhereInput;

/** Angebote/ABs, zu denen Rechnungen gehoeren: direkt, aus der Umwandlung oder ueber einen Lieferschein. */
export async function quotesOfInvoices(db: Db, orgId: string, invoiceIds: readonly string[], seen: Set<string> = new Set()): Promise<string[]> {
  const ids = [...new Set(invoiceIds)].filter((id) => !seen.has(id));
  if (ids.length === 0) return [];
  for (const id of ids) seen.add(id);
  const outgoing = await inChunks(ids, (c) => db.documentRelation.findMany({ where: { orgId, ...FROM_INVOICE, fromId: { in: c } }, select: { toId: true } }));
  const incoming = await inChunks(ids, (c) => db.documentRelation.findMany({ where: { orgId, ...TO_INVOICE, toId: { in: c } }, select: { fromId: true } }));
  const viaNote = await inChunks(ids, (c) => db.invoice.findMany({ where: { orgId, id: { in: c }, sourceType: "DELIVERY_NOTE", sourceId: { not: null } }, select: { sourceId: true } }));
  return [...new Set([
    ...outgoing.map((r) => r.toId),
    ...incoming.map((r) => r.fromId),
    ...(await quotesOfNotes(db, orgId, viaNote.map((i) => i.sourceId as string), seen)),
  ])];
}

/** Positionen mit ihrem Netto nach Belegrabatt/-aufschlag, je Steuersatz auf den Cent verteilt. */
function agreedLines(quote: Omit<Parameters<typeof quoteTotals>[0], "lines"> & { id: string; lines: (Omit<ChainLine, "quoteId" | "key" | "agreedCents"> & { lineType: string })[] }): ChainLine[] {
  const agreed = new Map<string, number>();
  for (const b of quoteTotals(quote).breakdown) {
    const own = quote.lines.filter((l) => rateKey(l) === rateKey(b));
    const nets = allocateProportional(b.netCents, own.map((l) => l.lineNetCents));
    own.forEach((l, i) => agreed.set(l.id, nets[i]));
  }
  return quote.lines.map((l) => ({ ...l, quoteId: quote.id, key: rateKey(l), agreedCents: agreed.get(l.id) ?? 0 }));
}

interface Matchable {
  position: number;
  description: string;
  unit: string;
  articleNumber: string | null;
  quantityMilli: number;
  unitNetPriceCents: number;
  taxRate: number;
}
const same = (a: string | null, b: string | null): boolean => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
/** Zuordnung kopierter Positionen (AB, Rechnung) zur Angebotsposition, von genau zu grob. */
const LINE_RULES: ((a: Matchable, b: Matchable) => boolean)[] = [
  (a, b) => same(a.description, b.description) && same(a.articleNumber, b.articleNumber) && a.unit === b.unit && a.unitNetPriceCents === b.unitNetPriceCents && a.quantityMilli === b.quantityMilli,
  (a, b) => same(a.description, b.description) && a.unit === b.unit,
  (a, b) => !!a.articleNumber && same(a.articleNumber, b.articleNumber) && a.unit === b.unit,
  // Nur die Bezeichnung geaendert: gleiche Stelle im Beleg und gleicher Preis oder gleiche Menge.
  (a, b) => a.position === b.position && a.unit === b.unit && a.taxRate === b.taxRate && (a.unitNetPriceCents === b.unitNetPriceCents || a.quantityMilli === b.quantityMilli),
];

/** Kopierte Position -> Ursprung; jede Position hoechstens einmal, nicht zuordenbare fehlen. */
function assignLines<A extends Matchable, B extends Matchable>(origins: readonly A[], copies: readonly B[], rules = LINE_RULES): Map<B, A> {
  const free = new Set(origins);
  const result = new Map<B, A>();
  for (const matches of rules) {
    for (const line of copies) {
      const hit = result.has(line) ? undefined : [...free].find((o) => matches(o, line));
      if (!hit) continue;
      free.delete(hit);
      result.set(line, hit);
    }
  }
  return result;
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
          OR: [TO_INVOICE, FROM_INVOICE],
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
    db.quote.findMany({
      where: { orgId, ...c },
      select: {
        id: true, number: true, kind: true, status: true, grossTotalCents: true, convertedToInvoiceId: true,
        documentDiscountPermille: true, documentDiscountCents: true, documentChargePermille: true, documentChargeCents: true,
        lines: { where: { lineType: "ITEM" }, select: { ...lineSelect, lineType: true }, orderBy: { position: "asc" } },
      },
    }));
  const linesOf = new Map(quotes.map((q) => [q.id, agreedLines(q)]));
  const lines = [...linesOf.values()].flat();

  // CONVERTED_TO zeigt vom Beleg auf die Rechnung, die uebrigen von der Rechnung auf den Beleg.
  const quoteIdList = quotes.map((q) => q.id);
  const links = [
    ...(await inChunks(quoteIdList, (c) => db.documentRelation.findMany({ where: { orgId, ...TO_INVOICE, fromId: { in: c } }, select: { fromId: true, toId: true } })))
      .map((r) => ({ quoteId: r.fromId, invoiceId: r.toId, type: "CONVERTED_TO" })),
    ...quotes.flatMap((q) => (q.convertedToInvoiceId ? [{ quoteId: q.id, invoiceId: q.convertedToInvoiceId, type: "CONVERTED_TO" }] : [])),
    ...(await inChunks(quoteIdList, (c) => db.documentRelation.findMany({ where: { orgId, ...FROM_INVOICE, toId: { in: c } }, select: { fromId: true, toId: true, relationType: true } })))
      .map((r) => ({ quoteId: r.toId, invoiceId: r.fromId, type: r.relationType })),
  ];
  const invoices = new Map((await collectByIdSet([...new Set(links.map((l) => l.invoiceId))], (c) => db.invoice.findMany({ where: { orgId, ...c }, select: invoiceSelect }))).map((i) => [i.id, withShares(i)]));

  // Rechnungs- und Lieferscheinpositionen -> Position des Angebots/der AB. Stornierte Rechnungen gehoeren dazu: ein
  // Lieferschein daraus liefert weiter dieselbe Leistung.
  const quoteOfOrigin = new Map([...quoteIdList.map((id) => [id, id] as const), ...lines.map((l) => [l.id, l.quoteId] as const)]);
  const originOf = new Map([...quoteOfOrigin.keys()].map((id) => [id, id]));
  for (const link of links) {
    const invoice = invoices.get(link.invoiceId);
    if (!invoice) continue;
    if (link.type === "PARTIAL_OF" || link.type === "DOWNPAYMENT_OF") {
      for (const l of invoice.lines) if (l.share) originOf.set(l.id, link.quoteId);
      continue;
    }
    for (const [line, quoteLine] of assignLines(linesOf.get(link.quoteId) ?? [], invoice.lines, [...LINE_RULES, (a, b) => a.position === b.position])) originOf.set(line.id, quoteLine.id);
  }
  const notes = new Map<string, { lines: NoteLine[]; viaInvoiceId: string | null }>();
  const noteInvoices: ChainInvoice[] = [];
  let sourced = await noteLinesOfSource(db, orgId, "QUOTE", lines.map((l) => ({ ...l, docId: l.quoteId })));
  let billed = [...invoices.values()];
  while (sourced.length + billed.length > 0) {
    const invoiceOfLine = new Map(billed.flatMap((i) => i.lines.map((l) => [l.id, i.id] as const)));
    for (const i of billed) {
      const viaNote = notes.get(i.sourceId ?? "")?.lines.flatMap((l) => quoteOfOrigin.get(l.sourceLineId ?? "") ?? [])[0];
      for (const l of i.lines) {
        const origin = l.share ? viaNote : originOf.get(l.sourceLineId ?? "");
        if (origin) originOf.set(l.id, origin);
      }
    }
    sourced.push(...(await noteLinesOfSource(db, orgId, "INVOICE", billed.flatMap((i) => i.lines.map((l) => ({ ...l, docId: i.id }))))));
    const fresh = new Map(sourced.filter((l) => !notes.has(l.deliveryNoteId)).map((l) => [l.deliveryNoteId, invoiceOfLine.get(l.sourceLineId) ?? null]));
    for (const l of sourced) {
      const origin = originOf.get(l.sourceLineId);
      if (origin) originOf.set(l.id, origin);
    }
    for (const [id, viaInvoiceId] of fresh) notes.set(id, { lines: [], viaInvoiceId });
    const noteLines = await inChunks([...fresh.keys()], (c) => db.deliveryNoteLine.findMany({ where: { deliveryNoteId: { in: c } }, select: noteLineSelect, orderBy: { position: "asc" } }));
    for (const l of noteLines) notes.get(l.deliveryNoteId)?.lines.push({ ...l, sourceLineId: originOf.get(l.id) ?? null });
    billed = (await inChunks([...fresh.keys()], (c) => db.invoice.findMany({ where: { orgId, type: "PARTIAL", sourceType: "DELIVERY_NOTE", sourceId: { in: c } }, select: invoiceSelect }))).map(withShares);
    noteInvoices.push(...billed);
    sourced = [];
  }

  const notePartialsOf = new Map<string, NotePartial[]>();
  for (const invoice of noteInvoices) {
    const note = notes.get(invoice.sourceId as string);
    if (!note || invoice.status === "CANCELLED") continue;
    for (const quoteId of new Set(note.lines.flatMap((l) => quoteOfOrigin.get(l.sourceLineId ?? "") ?? []))) push(notePartialsOf, quoteId, { invoice, noteLines: note.lines, viaInvoiceId: note.viaInvoiceId });
  }
  const linkedIds = new Map<string, string[]>();
  for (const l of links) push(linkedIds, `${l.type}:${l.quoteId}`, l.invoiceId);
  const linked = (type: string, quoteId: string): ChainInvoice[] =>
    [...new Set(linkedIds.get(`${type}:${quoteId}`))]
      .flatMap((id) => invoices.get(id) ?? [])
      .filter((i) => i.status !== "CANCELLED")
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  const docs = new Map(quotes.map((q): [string, ChainDoc] => [q.id, {
    id: q.id,
    number: q.number,
    kind: q.kind,
    status: q.status,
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

/** Eine Leistung der Kette: groesste Menge, die einer der Belege nennt, und ihr Wert nach Belegrabatt/-aufschlag. */
interface Service {
  description: string;
  quantityMilli: number;
  /** Positionen von Angebot und ABs ueber diese Leistung. */
  lines: ChainLine[];
}

interface ServiceMap {
  /** Position (Angebot/AB) -> Leistung. */
  of: Map<string, Service>;
  /** Vereinbartes Netto je Steuersatz (`rateKey`) und insgesamt. */
  limits: Map<string, number>;
  totalCents: number;
}

const add = <K>(map: Map<K, number>, key: K, value: number): void => void map.set(key, (map.get(key) ?? 0) + value);
const sum = (values: Iterable<number>): number => [...values].reduce((s, v) => s + v, 0);
const quantityShare = (cents: number, quantityMilli: number, ofMilli: number): number => (ofMilli > 0 ? mulDivRoundHalfUp(cents, quantityMilli, ofMilli) : 0);

/** Wert der ganzen Leistung zu einem Steuersatz; bei verschiedenen Preisen in Angebot und AB gilt der hoehere. */
const serviceValue = (service: Service, key: string): number =>
  Math.max(0, ...service.lines.filter((l) => l.key === key).map((l) => quantityShare(l.agreedCents, service.quantityMilli, l.quantityMilli)));

function serviceMap(services: Iterable<Service>): ServiceMap {
  const map: ServiceMap = { of: new Map(), limits: new Map(), totalCents: 0 };
  for (const service of services) {
    const values = [...new Set(service.lines.map((l) => l.key))].map((key) => [key, serviceValue(service, key)] as const);
    for (const [key, cents] of values) add(map.limits, key, cents);
    map.totalCents += Math.max(0, ...values.map(([, cents]) => cents));
    for (const l of service.lines) map.of.set(l.id, service);
  }
  return map;
}

const newService = (line: ChainLine): Service => ({ description: line.description, quantityMilli: line.quantityMilli, lines: [line] });

/** Leistungen eines einzelnen Belegs. */
const ownServices = (doc: ChainDoc): ServiceMap => serviceMap(doc.lines.map(newService));

/** Leistungen der Kette: jede Position der AB wird ihrer Angebotsposition zugeordnet oder zaehlt als Mehrleistung. */
function chainServices(chain: QuoteChain, counted: readonly ChainDoc[]): ServiceMap {
  const [root, ...confirmations] = chain;
  const services = new Map(root.lines.map((l) => [l.id, newService(l)]));
  for (const doc of confirmations) {
    // Eine stornierte/abgelehnte AB ohne Rechnung erhoeht die vereinbarte Leistung nicht.
    if (!counted.includes(doc) && (doc.status === "CANCELLED" || doc.status === "REJECTED")) continue;
    const hits = assignLines(root.lines, doc.lines);
    for (const line of doc.lines) {
      const service = services.get(hits.get(line)?.id ?? "");
      if (!service) {
        services.set(line.id, newService(line));
        continue;
      }
      service.lines.push(line);
      service.quantityMilli = Math.max(service.quantityMilli, line.quantityMilli);
    }
  }
  return serviceMap(services.values());
}

/** Anteil an den Positionen (Prozent/Betrag): Netto der Rechnung und Wert der Positionen, je Steuersatz. */
interface Share {
  nets: Map<string, number>;
  of: Map<string, number>;
}

/** Was eine Rechnung (bei Abschlag/Schlussrechnung: alle zusammen) von einem Beleg der Kette berechnet. */
interface Claim {
  doc: ChainDoc;
  kind: "FULL" | "DOWNPAYMENT" | "PARTIAL";
  invoices: ChainInvoice[];
  items: { line: ChainLine; quantityMilli: number }[];
  /** null: die Mengen in `items` sind voll berechnet. */
  share: Share | null;
}

/** Netto je Steuersatz nach Belegrabatt/-aufschlag der Rechnung, fuer alle oder nur diese Positionen. */
function netsOf(invoice: ChainInvoice, lines: ChainInvoice["lines"] = invoice.lines): Map<string, number> {
  const base = new Map<string, number>();
  for (const l of lines) add(base, rateKey(l), l.lineNetCents);
  for (const b of JSON.parse(invoice.taxBreakdownJson) as TaxBreakdownEntry[]) {
    const own = base.get(rateKey(b));
    if (own !== undefined && b.baseNetCents > 0) base.set(rateKey(b), mulDivRoundHalfUp(own, b.netCents, b.baseNetCents));
  }
  return base;
}

/** Netto des berechneten Anteils; von Hand ergaenzte Positionen einer Anteils-Rechnung gehoeren nicht zum Angebot. */
const shareNets = (invoice: ChainInvoice): Map<string, number> => netsOf(invoice, invoice.lines.filter((l) => l.share));

function claimsOf(doc: ChainDoc, counts: (i: ChainInvoice) => boolean): Claim[] {
  const claims: Claim[] = [];
  const ownLines = new Map(doc.lines.map((l) => [l.id, l]));
  const everything = doc.lines.map((line) => ({ line, quantityMilli: line.quantityMilli }));
  const ofDoc = (invoice: ChainInvoice, nets: Map<string, number>): Claim => ({ doc, kind: "PARTIAL", invoices: [invoice], items: everything, share: { nets, of: ownServices(doc).limits } });

  // Jede Umwandlung berechnet die ganze Leistung. Ebenso die Schlussrechnung samt der Abschlaege, die sie abzieht; ohne
  // sie reservieren die Abschlaege die ganze Leistung.
  for (const invoice of doc.converted.filter(counts)) claims.push({ doc, kind: "FULL", invoices: [invoice], items: everything, share: null });
  const finals = doc.finals.filter(counts);
  const downpayments = doc.downpayments.filter(counts);
  for (const invoice of finals) claims.push({ doc, kind: "FULL", invoices: [invoice], items: everything, share: null });
  if (finals.length === 0 && downpayments.length > 0) claims.push({ doc, kind: "DOWNPAYMENT", invoices: downpayments, items: everything, share: null });

  for (const invoice of doc.partials.filter(counts)) {
    const items = invoice.lines.flatMap((l) => { const line = ownLines.get(l.sourceLineId ?? ""); return line ? [{ line, quantityMilli: l.quantityMilli }] : []; });
    claims.push(items.length > 0 ? { doc, kind: "PARTIAL", invoices: [invoice], items, share: null } : ofDoc(invoice, shareNets(invoice)));
  }
  for (const { invoice, noteLines } of doc.notePartials.filter((p) => counts(p.invoice))) {
    const noteLineById = new Map(noteLines.map((l) => [l.id, l]));
    const billed = invoice.lines.filter((l) => l.sourceLineId);
    // Der Lieferschein nennt nur einen Anteil am Beleg (er stammt aus einer Anteils-Rechnung).
    const shares = invoice.lines.filter((l) => (billed.length > 0 ? noteLineById.get(l.sourceLineId ?? "")?.sourceLineId === doc.id : noteLines.some((n) => n.sourceLineId === doc.id)));
    if (shares.length > 0) claims.push(ofDoc(invoice, netsOf(invoice, shares)));
    if (billed.length > 0) {
      const items = billed.flatMap((l) => { const line = ownLines.get(noteLineById.get(l.sourceLineId as string)?.sourceLineId ?? ""); return line ? [{ line, quantityMilli: l.quantityMilli }] : []; });
      if (items.length > 0) claims.push({ doc, kind: "PARTIAL", invoices: [invoice], items, share: null });
      continue;
    }
    if (shares.length > 0) continue;
    // Anteil am Lieferschein: Positionen zum Angebotspreis nach Belegrabatt, die uebrigen zu ihrem Lieferscheinpreis.
    const of = new Map<string, number>();
    const items: Claim["items"] = [];
    for (const l of noteLines) {
      const line = ownLines.get(l.sourceLineId ?? "");
      if (line) items.push({ line, quantityMilli: l.quantityMilli });
      const samePrice = line != null && l.unitNetPriceCents === line.unitNetPriceCents && l.taxRate === line.taxRate;
      add(of, line && l.taxRate === line.taxRate ? line.key : rateKey({ taxCategory: "S", taxRate: l.taxRate ?? 0 }), samePrice ? quantityShare(line.agreedCents, l.quantityMilli, line.quantityMilli) : roundHalfUp((l.quantityMilli * (l.unitNetPriceCents ?? 0)) / MILLI));
    }
    // Bestand: frueher fehlte hier der Belegrabatt. Eine festgeschriebene Rechnung zaehlt ihre Positionen hoechstens einmal.
    const nets = shareNets(invoice);
    if (invoice.status !== "DRAFT") for (const [key, cents] of nets) if (of.has(key)) nets.set(key, Math.min(cents, of.get(key) as number));
    claims.push({ doc, kind: "PARTIAL", invoices: [invoice], items, share: { nets, of } });
  }
  return claims;
}

const portion = (value: number, part: number, of: number): number => (of > 0 ? Number((BigInt(value) * BigInt(part)) / BigInt(of)) : 0);

/** Netto zu Steuersaetzen, die die Quelle nicht kennt (im Entwurf geaendert); es zaehlt nur in der Summe. */
const foreignNet = (share: Share): number => sum([...share.nets].map(([key, cents]) => (share.of.get(key) ? 0 : cents)));

/** Belegte Menge je Leistung (nur Positions-/Mengenrechnungen) und belegter Wert je Steuersatz und insgesamt. */
function usage(claims: readonly Claim[], services: ServiceMap) {
  const u = { milli: new Map<Service, number>(), byKey: new Map<string, number>(), totalCents: 0, roundings: new Map<string, number>() };
  for (const c of claims) {
    const claimed = new Map<string, number>();
    for (const item of c.items) {
      const service = services.of.get(item.line.id);
      if (!service) continue;
      add(claimed, item.line.key, quantityShare(serviceValue(service, item.line.key), item.quantityMilli, service.quantityMilli));
      if (c.share) continue;
      add(u.milli, service, item.quantityMilli);
      add(u.roundings, item.line.key, 1);
    }
    if (c.share) u.totalCents += portion(sum(claimed.values()), foreignNet(c.share), sum(c.share.of.values()));
    for (const [key, cents] of claimed) {
      const value = c.share ? portion(cents, c.share.nets.get(key) ?? 0, c.share.of.get(key) ?? 0) : cents;
      add(u.byKey, key, value);
      u.totalCents += value;
      if (c.share) add(u.roundings, key, 1);
    }
  }
  return u;
}

const rateText = (key: string): string => formatTaxPercent(Number(key.split(":")[1]));

type Overrun = { service: Service; milli: number } | { text: string; limitText: string; key: string | null };

/** Erste Ueberschreitung durch `mine`, oder null. Je Beitrag ist 1 Cent Rundung erlaubt. */
function overrun(claims: readonly Claim[], mine: Claim, services: ServiceMap): Overrun | null {
  const u = usage(claims, services);
  if (!mine.share) {
    for (const item of mine.items) {
      const service = services.of.get(item.line.id);
      const milli = service ? (u.milli.get(service) ?? 0) : 0;
      if (service && milli > service.quantityMilli) return { service, milli };
    }
  }
  for (const [key, cents] of usage([mine], services).byKey) {
    const [billed, limit] = [u.byKey.get(key) ?? 0, services.limits.get(key) ?? 0];
    if (cents > 0 && billed > limit + (u.roundings.get(key) ?? 0)) return { key, text: `${billed} Cent netto zu ${rateText(key)}`, limitText: `${limit} Cent netto zu ${rateText(key)}` };
  }
  return u.totalCents > services.totalCents + sum(u.roundings.values()) ? { key: null, text: `${u.totalCents} Cent netto`, limitText: `${services.totalCents} Cent netto` } : null;
}

/** Wert der ueber Lieferscheine berechneten Leistung dieses Belegs je Steuersatz (Teilrechnungen direkt aus dem Beleg nicht). */
export function billedViaNotes(chain: QuoteChain, quoteId: string): { netByKey: Map<string, number>; count: number } {
  const doc = chain.find((d) => d.id === quoteId);
  if (!doc) return { netByKey: new Map(), count: 0 };
  const claims = claimsOf({ ...doc, converted: [], finals: [], downpayments: [], partials: [] }, () => true);
  return { netByKey: usage(claims, ownServices(doc)).byKey, count: claims.length };
}

/**
 * Positionen, fuer die diese Teilrechnung mehr verlangt als vereinbart: Netto der verknuepften Positionen nach Belegrabatt
 * und -aufschlag gegen den Wert derselben Menge im Beleg. Ein im Lieferschein geaenderter Preis gilt als vereinbart.
 */
function priceExcess(doc: ChainDoc, invoiceId: string): { names: string[]; billedCents: number; agreedCents: number } | null {
  const note = doc.notePartials.find((p) => p.invoice.id === invoiceId);
  const invoice = note?.invoice ?? doc.partials.find((i) => i.id === invoiceId);
  // Aus einer Rechnung der Kette gelten deren Preise, nicht die des Angebots.
  if (!invoice || note?.viaInvoiceId) return null;
  const ownLines = new Map(doc.lines.map((l) => [l.id, l]));
  const noteLines = new Map((note?.noteLines ?? []).map((l) => [l.id, l]));
  const rows = invoice.lines.flatMap((l) => {
    const noteLine = noteLines.get(l.sourceLineId ?? "");
    const line = ownLines.get((note ? noteLine?.sourceLineId : l.sourceLineId) ?? "");
    if (!line) return [];
    const agreed = quantityShare(line.agreedCents, l.quantityMilli, line.quantityMilli);
    const viaNote = noteLine && noteLine.unitNetPriceCents !== line.unitNetPriceCents ? roundHalfUp((l.quantityMilli * (noteLine.unitNetPriceCents ?? 0)) / MILLI) : 0;
    return [{ name: line.description, billedCents: sum(netsOf(invoice, [l]).values()), agreedCents: Math.max(agreed, viaNote) }];
  });
  const billedCents = sum(rows.map((r) => r.billedCents));
  const agreedCents = sum(rows.map((r) => r.agreedCents));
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
  const together = chain.length > 1 ? ` ${chain.map(docLabel).join(" und ")} gehoeren zusammen und werden nur einmal berechnet.` : "";
  const downpayment = others.find((c) => c.kind === "DOWNPAYMENT");
  const hint = downpayment
    ? `Bitte den Rest ueber die Schlussrechnung zu ${docLabel(downpayment.doc)} abrechnen.`
    : others.every((c) => c.kind === "PARTIAL")
      ? "Offen ist nur noch der Rest; bitte als Teilrechnung abrechnen."
      : "Fuer eine neue Berechnung zuerst diese Rechnung stornieren.";
  return `Diese Leistung ist bereits berechnet: ${parts.join("; ")}.${together} ${hint}`;
}

/**
 * Wirft, wenn die (bereits gespeicherte und verknuepfte) Rechnung `invoiceId` zusammen mit den uebrigen Rechnungen
 * der Kette mehr berechnet als Angebot und ABs nennen, nach Menge und je Steuersatz. Beim Anlegen zaehlen auch
 * Entwuerfe, beim Festschreiben (`finalizedOnly`) nur festgeschriebene Rechnungen: von zwei widerspruechlichen
 * Entwuerfen bleibt einer moeglich. Bewertet wird mit den Angebotspreisen. Eine Teilrechnung, deren Entwurf von Hand
 * verteuert wurde (Preis, Rabatt, Aufschlag), wird beim Festschreiben abgelehnt; eine frei ergaenzte Position ist eine
 * bewusste Mehrleistung. Zuletzt gilt beim Festschreiben `assertWithinService`.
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
  for (const chain of await loadQuoteChains(tx, orgId, quoteIds)) {
    // Ein Rechnungsentwurf, aus dem der Lieferschein stammt, ist derselbe Vorgang: nur eine der beiden laesst sich festschreiben.
    const origins = chain.flatMap((d) => d.notePartials.filter((p) => p.invoice.id === invoiceId).map((p) => p.viaInvoiceId));
    const counts = (i: ChainInvoice): boolean =>
      i.id === invoiceId || FINALIZED_INVOICE_STATUSES.includes(i.status) || (!opts.finalizedOnly && !origins.includes(i.id));
    const claims = chain.flatMap((d) => claimsOf(d, counts));
    for (const doc of chain) {
      const own = claims.filter((c) => c.doc === doc);
      const isMine = (c: Claim): boolean => c.invoices.some((i) => i.id === invoiceId) || (c.invoices.some((i) => i.type === "FINAL") && doc.downpayments.some((i) => i.id === invoiceId));
      const mine = own.find(isMine);
      if (!mine) continue;

      const ownOverrun = overrun(own, mine, ownServices(doc));
      if (ownOverrun) {
        const others = own.filter((c) => c !== mine);
        if (mine.kind !== "PARTIAL" || others.some((c) => c.kind !== "PARTIAL")) throw toError(conflictMessage(others, [doc]));
        if ("service" in ownOverrun) {
          const { service, milli } = ownOverrun;
          throw toError(`Position "${service.description}" aus ${docLabel(doc)} waere mit Menge ${formatQuantity(milli)} statt ${formatQuantity(service.quantityMilli)} berechnet (alle Teilrechnungen direkt und ueber Lieferscheine zusammen).`);
        }
        throw toError(`Die Teilrechnungen zu ${docLabel(doc)}, direkt und ueber Lieferscheine zusammen (${ownOverrun.text}), wuerden die Gesamtleistung (${ownOverrun.limitText}) uebersteigen.`);
      }

      const price = opts.finalizedOnly ? priceExcess(doc, invoiceId) : null;
      if (price) {
        throw toError(
          `Fuer "${price.names.join('", "')}" aus ${docLabel(doc)} wuerde mehr berechnet als dort vereinbart (${price.billedCents} statt ${price.agreedCents} Cent netto). Eine Mehrleistung bitte als zusaetzliche Position eintragen.`,
        );
      }

      const others = claims.filter((c) => c.doc !== doc);
      if (others.length === 0) continue;
      const services = chainServices(chain, claims.map((c) => c.doc));
      const chainOverrun = overrun(claims, mine, services);
      if (!chainOverrun) continue;
      const touches = (c: Claim): boolean =>
        "service" in chainOverrun ? c.share !== null || c.items.some((i) => services.of.get(i.line.id) === chainOverrun.service) : chainOverrun.key === null || c.items.some((i) => i.line.key === chainOverrun.key);
      const hit = others.filter(touches);
      throw toError(conflictMessage(hit.length > 0 ? hit : others, chain));
    }
    if (opts.finalizedOnly) await assertWithinService(tx, orgId, chain, invoiceId, toError);
  }
}

/**
 * Letzte Sicherung vor der Nummernvergabe, unabhaengig von den Pruefungen darueber: die festgeschriebenen Rechnungen der
 * ganzen Kette samt dieser berechnen je Steuersatz hoechstens die vereinbarte Leistung. Gezaehlt wird das Netto jeder
 * einzelnen Rechnung abzueglich ihrer Gutschriften, die Schlussrechnung abzueglich ihrer Abschlaege. Positionen einer
 * Teilrechnung zaehlen mit Menge mal Angebotspreis (einen hoeheren Preis prueft `priceExcess`), freie Zusatzpositionen
 * nicht. Je Beitrag ist 1 Cent Rundung erlaubt.
 */
export async function assertWithinService(tx: Tx, orgId: string, chain: QuoteChain, invoiceId: string, toError: (message: string) => Error): Promise<void> {
  const counts = (i: ChainInvoice): boolean => i.id === invoiceId || FINALIZED_INVOICE_STATUSES.includes(i.status);
  const billed = new Map<string, { invoice: ChainInvoice; nets: Map<string, number>; roundings: number }>();
  const put = (invoice: ChainInvoice, nets: Iterable<[string, number]>, roundings = 1): void => {
    const entry = billed.get(invoice.id) ?? { invoice, nets: new Map<string, number>(), roundings: 0 };
    for (const [key, cents] of nets) add(entry.nets, key, cents);
    entry.roundings += roundings;
    billed.set(invoice.id, entry);
  };
  for (const doc of chain) {
    const own = ownServices(doc);
    for (const i of [...doc.converted, ...doc.finals].filter(counts)) put(i, [...netsOf(i)].map(([key, cents]) => [key, Math.min(cents, own.limits.get(key) ?? 0)]));
    for (const i of doc.downpayments.filter(counts)) put(i, netsOf(i));
    for (const c of claimsOf(doc, counts)) if (c.kind === "PARTIAL") put(c.invoices[0], usage([c], own).byKey, c.share ? 1 : c.items.length);
  }

  const credits = await inChunks([...billed.keys()], (c) =>
    tx.invoice.findMany({ where: { orgId, type: "CREDIT_NOTE", correctsInvoiceId: { in: c }, status: { notIn: ["DRAFT", "CANCELLED"] } }, select: { correctsInvoiceId: true, taxBreakdownJson: true } }));
  for (const c of credits) {
    const entry = billed.get(c.correctsInvoiceId as string)!;
    entry.roundings += 1;
    for (const e of JSON.parse(c.taxBreakdownJson) as TaxBreakdownEntry[]) entry.nets.set(rateKey(e), Math.max(0, (entry.nets.get(rateKey(e)) ?? 0) + e.netCents));
  }
  const deductions = await inChunks([...billed.keys()], (c) => tx.finalInvoiceDeduction.findMany({ where: { finalInvoiceId: { in: c } } }));
  for (const d of deductions) add(billed.get(d.finalInvoiceId)!.nets, rateKey(d), -d.netCents);
  const mine = billed.get(invoiceId);
  if (!mine) return;
  // Den Abzug einer neuen Schlussrechnung schreibt erst das Festschreiben.
  const source = chain.find((d) => d.finals.some((i) => i.id === invoiceId));
  if (source) for (const r of (await effectiveDownpayments(tx, orgId, source.id)).flatMap((d) => d.rows)) add(mine.nets, rateKey(r), -r.netCents);

  const all = [...billed.values()];
  for (const [key, limit] of chainServices(chain, chain.filter((d) => claimsOf(d, counts).length > 0)).limits) {
    const cents = sum(all.map((e) => e.nets.get(key) ?? 0));
    if ((mine.nets.get(key) ?? 0) <= 0 || cents <= limit + sum(all.map((e) => e.roundings))) continue;
    const others = all.filter((e) => e !== mine && (e.nets.get(key) ?? 0) > 0).map((e) => invoiceText(e.invoice));
    throw toError(
      `Zu ${chain.map(docLabel).join(" und ")} waeren mit diesem Beleg ${cents} Cent netto zu ${rateText(key)} berechnet, vereinbart sind ${limit} Cent.${others.length > 0 ? ` Bereits berechnet: ${others.join(", ")}.` : ""} Eine Mehrleistung bitte als zusaetzliche Position eintragen, sonst zuerst eine dieser Rechnungen stornieren.`,
    );
  }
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
  const services = chainServices(chain, [doc, ...claims.map((c) => c.doc)]);

  // Mengen je Leistung: genau (Positionen) und einschliesslich der Anteile (fuer den Prozentwert).
  const exact = { own: new Map<Service, number>(), all: new Map<Service, number>() };
  const spread = new Map<Service, number>();
  for (const c of claims) {
    // Die Anzeige zaehlt Abschlaege mit ihrem Betrag, nicht mit der ganzen (reservierten) Leistung.
    const downpaid = c.kind === "DOWNPAYMENT" ? new Map<string, number>() : null;
    if (downpaid) for (const [key, cents] of c.invoices.flatMap((i) => [...netsOf(i)])) add(downpaid, key, cents);
    const share: Share | null = downpaid ? { nets: downpaid, of: ownServices(c.doc).limits } : c.share;
    for (const { line, quantityMilli } of c.items) {
      const service = services.of.get(line.id);
      if (!service) continue;
      add(spread, service, share ? portion(quantityMilli, share.nets.get(line.key) ?? 0, share.of.get(line.key) ?? 0) + portion(quantityMilli, foreignNet(share), sum(share.of.values())) : quantityMilli);
      if (share || c.kind !== "PARTIAL") continue;
      add(exact.all, service, quantityMilli);
      if (c.doc === doc) add(exact.own, service, quantityMilli);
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
    value += quantityShare(line.agreedCents, Math.min(line.quantityMilli, taken(line, spread.get(service) ?? 0)), line.quantityMilli);
  }
  const totalCents = sum(doc.lines.map((l) => l.agreedCents));

  const ownServiceSet = new Set(doc.lines.map((l) => services.of.get(l.id)));
  const others = chain.flatMap((d) => {
    if (d === doc) return [];
    const hits = claims.filter((c) => c.doc === d && c.items.some((i) => ownServiceSet.has(services.of.get(i.line.id))));
    const invoices = [...new Map(hits.flatMap((c) => c.invoices).map((i) => [i.id, { id: i.id, number: i.number }])).values()];
    return invoices.length > 0 ? [{ id: d.id, number: d.number, kind: d.kind, invoices }] : [];
  });
  return { doc, billedMilli, billedPermille: totalCents > 0 ? Math.min(1000, Math.round((value * 1000) / totalCents)) : 0, others };
}
