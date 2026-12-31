/**
 * Bestand lesen: immer die Summe der Bewegungen (StockMovement), nie ein gespeicherter Zaehlerstand.
 */
import { dbInternal } from "@/lib/db";
import { chunkIds } from "@/lib/id-filter";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

export interface StockLevel {
  totalMilli: number;
  /** Bestand je Ort (null = ohne Ort), nur Orte mit Menge ungleich 0. */
  byLocation: { locationId: string | null; milli: number }[];
}

const EMPTY: StockLevel = { totalMilli: 0, byLocation: [] };

/** Bestand je Artikel der Organisation; jeder angefragte Artikel hat einen Eintrag. */
export async function stockLevels(orgId: string, productIds: readonly string[], db: Db = dbInternal): Promise<Map<string, StockLevel>> {
  const out = new Map<string, StockLevel>(productIds.map((id) => [id, { totalMilli: 0, byLocation: [] }]));
  for (const chunk of chunkIds(productIds)) {
    const rows = await db.stockMovement.groupBy({ by: ["productId", "locationId"], where: { orgId, productId: { in: chunk } }, _sum: { quantityMilli: true } });
    for (const r of rows) {
      const level = out.get(r.productId);
      const milli = r._sum.quantityMilli ?? 0;
      if (!level || milli === 0) continue;
      level.totalMilli += milli;
      level.byLocation.push({ locationId: r.locationId, milli });
    }
  }
  return out;
}

export async function stockLevel(orgId: string, productId: string, db: Db = dbInternal): Promise<StockLevel> {
  return (await stockLevels(orgId, [productId], db)).get(productId) ?? EMPTY;
}

/** Gesamtbestand je Artikel, nur fuer die mit Bestandsfuehrung. */
export async function trackedTotals(orgId: string, products: readonly { id: string; trackStock: boolean }[]): Promise<Map<string, number>> {
  const ids = products.filter((p) => p.trackStock).map((p) => p.id);
  if (ids.length === 0) return new Map();
  return new Map([...(await stockLevels(orgId, ids))].map(([id, level]) => [id, level.totalMilli]));
}

/** Leer (0 oder darunter) oder am Mindestbestand angekommen. */
export function isLow(p: { minStockMilli: number | null }, milli: number): boolean {
  return milli <= Math.max(0, p.minStockMilli ?? 0);
}

/** Mindestens ein Artikel fuehrt Bestand. */
export async function productsTracked(orgId: string): Promise<boolean> {
  return (await dbInternal.product.findFirst({ where: { orgId, trackStock: true }, select: { id: true } })) !== null;
}

/** Lager wird genutzt (Artikel mit Bestand oder ein Lagerort): steuert den Menuepunkt "Lager". */
export async function stockInUse(orgId: string): Promise<boolean> {
  return (await productsTracked(orgId)) || (await dbInternal.storageLocation.findFirst({ where: { orgId }, select: { id: true } })) !== null;
}

/** Aktive Artikel mit Bestandsfuehrung, deren Bestand den Mindestbestand erreicht hat oder leer ist. */
export async function lowStockProductIds(orgId: string): Promise<string[]> {
  const products = await dbInternal.product.findMany({ where: { orgId, trackStock: true, isArchived: false }, select: { id: true, minStockMilli: true } });
  const levels = await stockLevels(orgId, products.map((p) => p.id));
  return products.filter((p) => isLow(p, levels.get(p.id)?.totalMilli ?? 0)).map((p) => p.id);
}

export interface MovementRow {
  id: string;
  occurredAt: Date;
  reason: string;
  quantityMilli: number;
  note: string | null;
  locationName: string | null;
  invoice: { id: string; number: string | null } | null;
}

/** Die letzten Bewegungen eines Artikels, neueste zuerst, mit Ort und Belegnummer. */
export async function recentMovements(orgId: string, productId: string, limit = 10): Promise<MovementRow[]> {
  const rows = await dbInternal.stockMovement.findMany({
    where: { orgId, productId },
    orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    take: limit,
    select: { id: true, occurredAt: true, reason: true, quantityMilli: true, note: true, invoiceId: true, location: { select: { name: true } } },
  });
  const ids = [...new Set(rows.flatMap((r) => r.invoiceId ?? []))];
  const invoices = ids.length > 0 ? await dbInternal.invoice.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, number: true } }) : [];
  const byId = new Map(invoices.map((i) => [i.id, i]));
  return rows.map(({ invoiceId, location, ...r }) => ({ ...r, locationName: location?.name ?? null, invoice: (invoiceId && byId.get(invoiceId)) || null }));
}
