/** Artikel aus dem Shop uebernehmen: fehlende anlegen, Abgleich ueber die Artikelnummer. Vorhandene Artikel bleiben, wie sie sind; in den Shop wird nie geschrieben. */
import { dbInternal } from "@/lib/db";
import { recordedTx } from "@/domain/audit/record";
import { createProductWithinTx } from "@/domain/product/save";
import { productSchema } from "@/schemas";
import { shopAdapter } from "@/lib/shop/registry";
import type { ShopProduct } from "@/lib/shop/types";
import { SHOP_ACTOR } from "./context";
import { accessFor, type ShopDeps, type ShopRow } from "./store";

const MAX_PAGES = 100;
export const PRODUCTS_EVERY_MS = 24 * 60 * 60 * 1000;

async function saveProduct(orgId: string, p: ShopProduct): Promise<boolean> {
  const parsed = productSchema.safeParse({
    name: p.title, articleNumber: p.sku, netPriceCents: p.priceCents, priceIncludesTax: p.priceIncludesTax, taxRate: p.taxRate === 7 ? 7 : 19, ...(p.gtin ? { gtin: p.gtin } : {}),
  });
  // Eine falsche EAN im Shop soll den Artikel nicht verhindern.
  const v = parsed.success ? parsed : productSchema.safeParse({ name: p.title, articleNumber: p.sku, netPriceCents: p.priceCents, priceIncludesTax: p.priceIncludesTax, taxRate: p.taxRate === 7 ? 7 : 19 });
  if (!v.success) return false;
  return recordedTx(orgId, async (tx) => {
    if (await tx.product.findFirst({ where: { orgId, articleNumber: p.sku }, select: { id: true } })) return false;
    await createProductWithinTx(tx, orgId, v.data, SHOP_ACTOR);
    return true;
  });
}

export async function syncProducts(row: ShopRow, now: Date, deps: ShopDeps = {}): Promise<number> {
  const access = accessFor(row, now, deps);
  const adapter = shopAdapter(row.provider);
  let created = 0;
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r: { items: ShopProduct[]; next: string | null } = await adapter.products(access, cursor);
    const items = r.items.filter((p) => p.sku !== "" && p.sku.length <= 60);
    const known = new Set((await dbInternal.product.findMany({ where: { orgId: row.orgId, articleNumber: { in: items.map((p) => p.sku) } }, select: { articleNumber: true } })).map((k) => k.articleNumber));
    for (const p of items) if (!known.has(p.sku) && (await saveProduct(row.orgId, p))) created += 1;
    if (r.next === null) break;
    cursor = r.next;
  }
  await dbInternal.shopConnection.update({ where: { id: row.id }, data: { productsAt: now } });
  return created;
}
