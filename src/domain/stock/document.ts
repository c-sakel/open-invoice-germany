/**
 * Bestand aus Belegen, immer in der Transaktion des Belegs. Gebucht wird genau einmal, beim Festschreiben der Rechnung:
 * Rechnung (INVOICE), Teilrechnung ueber Mengen/Positionen (PARTIAL) und Schlussrechnung (FINAL, traegt die
 * Gesamtleistung). Abschlagsrechnungen sind Vorauszahlungen, Anteilsrechnungen ("50 %") fuehren keinen Artikel; beide
 * buchen nichts. Angebote, Proforma und Lieferscheine laufen nicht ueber diese Stelle.
 * Der Bestand haelt eine Rechnung nie auf: auch unter null wird gebucht, der Hinweis kommt aus `stockWarnings`.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { chunkIds } from "@/lib/id-filter";
import { stockLevels } from "./levels";

type Tx = Prisma.TransactionClient;

const SALE_TYPES: ReadonlySet<string> = new Set(["INVOICE", "PARTIAL", "FINAL"]);

export interface StockLine {
  id: string;
  lineType: string;
  productId: string | null;
  quantityMilli: number;
  unit: string;
  unitNetPriceCents: number;
}

interface TrackedProduct {
  id: string;
  name: string;
  unit: string;
  defaultLocationId: string | null;
}

/** Artikel der Organisation mit Bestandsfuehrung zu den Positionen; ohne Verweis oder ohne Schalter leer. */
async function trackedProducts(db: PrismaClient | Tx, orgId: string, lines: readonly StockLine[]): Promise<Map<string, TrackedProduct>> {
  const ids = lines.flatMap((l) => (l.lineType === "ITEM" && l.productId ? [l.productId] : []));
  const out = new Map<string, TrackedProduct>();
  for (const chunk of chunkIds(ids)) {
    const rows = await db.product.findMany({ where: { orgId, trackStock: true, id: { in: chunk } }, select: { id: true, name: true, unit: true, defaultLocationId: true } });
    for (const p of rows) out.set(p.id, p);
  }
  return out;
}

/** Positionen, deren Menge eindeutig eine Menge des Artikels ist. Eine andere Einheit (Karton statt Stueck) ist nicht umrechenbar. */
function bookable(lines: readonly StockLine[], products: ReadonlyMap<string, TrackedProduct>) {
  const sold: { line: StockLine; product: TrackedProduct }[] = [];
  const otherUnit: TrackedProduct[] = [];
  for (const line of lines) {
    const product = line.lineType === "ITEM" && line.productId ? products.get(line.productId) : undefined;
    // Negativer Preis bei positiver Menge ist ein Abzug, keine Lieferung.
    if (!product || line.quantityMilli === 0 || line.unitNetPriceCents < 0) continue;
    if (line.unit !== product.unit) otherUnit.push(product);
    else sold.push({ line, product });
  }
  return { sold, otherUnit };
}

/** Abgang beim Festschreiben. Eine negative Menge (Ruecknahme auf der Rechnung) bucht entsprechend zurueck. */
export async function bookSaleWithinTx(tx: Tx, p: { orgId: string; invoiceId: string; type: string; lines: readonly StockLine[]; actor: string; now: Date }): Promise<void> {
  if (!SALE_TYPES.has(p.type)) return;
  const { sold } = bookable(p.lines, await trackedProducts(tx, p.orgId, p.lines));
  if (sold.length === 0) return;
  await tx.stockMovement.createMany({
    data: sold.map(({ line, product }) => ({
      orgId: p.orgId,
      productId: product.id,
      locationId: product.defaultLocationId,
      quantityMilli: -line.quantityMilli,
      reason: "SALE",
      occurredAt: p.now,
      invoiceId: p.invoiceId,
      originLineId: line.id,
      dedupeKey: `SALE:${line.id}`,
      createdBy: p.actor,
    })),
  });
}

interface OpenSale {
  productId: string;
  locationId: string | null;
  /** Noch nicht zurueckgebucht (mit dem Vorzeichen des Verkaufs, positiv = verkauft). */
  openMilli: number;
}

/** Was von den Verkaeufen dieser Rechnungspositionen noch nicht zurueckgebucht ist. */
async function openSales(tx: Tx, orgId: string, lineIds: readonly string[]): Promise<Map<string, OpenSale>> {
  const out = new Map<string, OpenSale>();
  for (const chunk of chunkIds(lineIds)) {
    const rows = await tx.stockMovement.findMany({
      where: { orgId, originLineId: { in: chunk } },
      select: { originLineId: true, productId: true, locationId: true, quantityMilli: true, reason: true, location: { select: { isArchived: true } } },
    });
    for (const r of rows) {
      const key = r.originLineId as string;
      const entry = out.get(key) ?? { productId: r.productId, locationId: null, openMilli: 0 };
      entry.openMilli -= r.quantityMilli;
      // Zurueck an den Ort des Verkaufs; ist er inzwischen archiviert, ohne Ort.
      if (r.reason === "SALE") entry.locationId = r.location?.isArchived ? null : r.locationId;
      out.set(key, entry);
    }
  }
  return out;
}

/** Storno: alles zurueck, was die Rechnung abgebucht hat und noch nicht ueber Teilgutschriften zurueck ist. */
export async function bookCancelWithinTx(tx: Tx, p: { orgId: string; lineIds: readonly string[]; creditId: string; actor: string; now: Date }): Promise<void> {
  const open = [...(await openSales(tx, p.orgId, p.lineIds))].filter(([, s]) => s.openMilli !== 0);
  if (open.length === 0) return;
  await tx.stockMovement.createMany({
    data: open.map(([lineId, s]) => ({
      orgId: p.orgId,
      productId: s.productId,
      locationId: s.locationId,
      quantityMilli: s.openMilli,
      reason: "CANCEL",
      occurredAt: p.now,
      invoiceId: p.creditId,
      originLineId: lineId,
      dedupeKey: `CANCEL:${lineId}`,
      createdBy: p.actor,
    })),
  });
}

/** Teil der Rechnungsposition, der ueber Menge oder Preisnachlass entscheidet. */
interface PricedLine {
  quantityMilli: number;
  unit: string;
  unitNetPriceCents: number;
  unitNetPriceMilliCents: number | null;
  discountPermille: number;
}

/**
 * Teilgutschrift: es kommt nur dann eindeutig Ware zurueck, wenn die Gutschriftsposition zu einer Rechnungsposition
 * gehoert und Einheit, Einzelpreis und Rabatt gleich sind. Ein anderer Preis ist ein Nachlass, der Bestand bleibt.
 */
export function creditReturnsGoods(credit: PricedLine, original: PricedLine): boolean {
  return (
    credit.quantityMilli > 0 &&
    original.quantityMilli > 0 &&
    credit.unit === original.unit &&
    credit.unitNetPriceCents === original.unitNetPriceCents &&
    (credit.unitNetPriceMilliCents ?? null) === (original.unitNetPriceMilliCents ?? null) &&
    credit.discountPermille === original.discountPermille
  );
}

/** Rueckgabe aus einer Teilgutschrift, je Rechnungsposition hoechstens so viel, wie noch verkauft ist. */
export async function bookReturnWithinTx(
  tx: Tx,
  p: { orgId: string; creditId: string; returns: readonly { creditLineId: string; originLineId: string; quantityMilli: number }[]; actor: string; now: Date },
): Promise<void> {
  if (p.returns.length === 0) return;
  const open = await openSales(tx, p.orgId, p.returns.map((r) => r.originLineId));
  const data = [];
  for (const r of p.returns) {
    const sale = open.get(r.originLineId);
    const quantityMilli = Math.min(r.quantityMilli, sale?.openMilli ?? 0);
    if (!sale || quantityMilli <= 0) continue;
    sale.openMilli -= quantityMilli;
    data.push({
      orgId: p.orgId,
      productId: sale.productId,
      locationId: sale.locationId,
      quantityMilli,
      reason: "CANCEL",
      occurredAt: p.now,
      invoiceId: p.creditId,
      originLineId: r.originLineId,
      dedupeKey: `RETURN:${r.creditLineId}`,
      createdBy: p.actor,
    });
  }
  if (data.length > 0) await tx.stockMovement.createMany({ data });
}

/** Hinweise vor dem Festschreiben: Artikel, deren Bestand unter null faellt, und solche mit abweichender Einheit. */
export async function stockWarnings(db: PrismaClient, orgId: string, type: string, lines: readonly StockLine[], opts: { alreadyBooked?: boolean } = {}): Promise<{ belowZero: string[]; otherUnit: string[] }> {
  if (!SALE_TYPES.has(type)) return { belowZero: [], otherUnit: [] };
  const products = await trackedProducts(db, orgId, lines);
  const { sold, otherUnit } = bookable(lines, products);
  const need = new Map<string, number>();
  for (const { line, product } of sold) need.set(product.id, (need.get(product.id) ?? 0) + line.quantityMilli);
  const levels = await stockLevels(orgId, [...need.keys()], db);
  const belowZero = [...need].filter(([id, milli]) => milli > 0 && (levels.get(id)?.totalMilli ?? 0) - (opts.alreadyBooked ? 0 : milli) < 0);
  return {
    belowZero: belowZero.map(([id]) => products.get(id)?.name ?? id),
    otherUnit: [...new Set(otherUnit.map((p) => p.name))],
  };
}
