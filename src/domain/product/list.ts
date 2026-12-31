/** Phase 10, Task 2 (task-2-facts.md): kleine Listenfunktion fuer die Product-Ressource. */
import { z } from "zod";
import { prisma, ciContains } from "@/lib/db";
import { nextSyncCursor, resolveSyncWindow, syncFilterShape, syncWhere, SYNC_ORDER_BY } from "@/domain/sync/updated-since";
import type { Prisma, Product } from "@/generated/prisma/client";
import { lowStockProductIds } from "@/domain/stock/levels";
import { collectByIdSet, ID_CHUNK_SIZE, type IdCond } from "@/lib/id-filter";
import { productListPageSchema } from "@/schemas/product-list";

export const productListFilterSchema = z.object({
  search: z.string().max(100).optional(),
  includeArchived: z.boolean().optional(),
  ...syncFilterShape,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ProductListFilter = z.infer<typeof productListFilterSchema>;

export interface ProductListResult {
  rows: Product[];
  total: number;
  limit: number;
  offset: number;
  /** Nur im Abgleich (updatedSince): Cursor der Folgeseite, null = letzte Seite. */
  nextCursor?: string | null;
}

export async function listProductsApi(orgId: string, rawFilter: unknown): Promise<ProductListResult> {
  const filter = productListFilterSchema.parse(rawFilter);
  const sync = resolveSyncWindow(rawFilter, filter);
  const where = {
    orgId,
    ...(filter.includeArchived ? {} : { isArchived: false }),
    ...(filter.search ? { OR: [{ name: ciContains(filter.search) }, { articleNumber: ciContains(filter.search) }] } : {}),
  };
  const windowWhere = sync ? { AND: [where, syncWhere({ since: sync.since, after: null })] } : where;
  const pageWhere = sync && sync.after ? { AND: [where, syncWhere(sync)] } : windowWhere;
  const [total, rows] = await Promise.all([
    prisma.product.count({ where: windowWhere }),
    prisma.product.findMany(
      sync
        ? { where: pageWhere, orderBy: [...SYNC_ORDER_BY], take: filter.limit }
        : { where, orderBy: { createdAt: "desc" }, skip: filter.offset, take: filter.limit },
    ),
  ]);
  return { rows, total, limit: filter.limit, offset: filter.offset, ...(sync ? { nextCursor: nextSyncCursor(rows, filter.limit) } : {}) };
}

export const PRODUCT_LIST_PAGE_SIZE = 50;

/** Where-Bedingung der Produktliste (rein): Org-Scope, Archiv, Suche in Name, Artikelnummer und Beschreibung. */
export function productListWhere(orgId: string, q: string | undefined, archived: boolean): Prisma.ProductWhereInput {
  const term = q?.trim();
  return {
    orgId,
    ...(archived ? {} : { isArchived: false }),
    ...(term ? { OR: [{ name: ciContains(term) }, { articleNumber: ciContains(term) }, { description: ciContains(term) }] } : {}),
  };
}

/** Eine Seite der Produktliste (50 Zeilen), sortiert nach Name. */
export async function listProductsPage(orgId: string, raw: unknown) {
  const input = productListPageSchema.parse(raw);
  const where = { ...productListWhere(orgId, input.q, input.archiviert === "1"), ...(input.bestand ? { trackStock: true } : {}) };
  const find = (cond: IdCond, page: { skip?: number; take?: number }) =>
    prisma.product.findMany({
      where: { ...where, ...(cond ?? {}) },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      ...page,
      select: { id: true, name: true, articleNumber: true, unit: true, netPriceCents: true, priceIncludesTax: true, taxRate: true, differential: true, isArchived: true, trackStock: true, minStockMilli: true },
    });
  const page = { skip: input.offset, take: PRODUCT_LIST_PAGE_SIZE };
  const low = input.bestand === "niedrig" ? await lowStockProductIds(orgId) : null;
  // Ueber 900 Ids (Grenze der Bind-Parameter): Bloecke laden und hier sortieren.
  const all = low && low.length > ID_CHUNK_SIZE ? (await collectByIdSet(low, (c) => find(c, {}))).sort((a, b) => a.name.localeCompare(b.name, "de")) : null;
  const cond: IdCond = low ? { id: { in: low } } : null;
  const [total, rows] = all
    ? [all.length, all.slice(page.skip, page.skip + page.take)]
    : await Promise.all([prisma.product.count({ where: { ...where, ...(cond ?? {}) } }), find(cond, page)]);
  return { rows, total, limit: PRODUCT_LIST_PAGE_SIZE, offset: input.offset };
}
