import "../openapi-zod-init"; // Fix-Runde 1: MUSS vor jedem z.object()-Aufruf hier stehen
import { trackedTotals } from "@/domain/stock/levels";
import { iso } from "./common";
import type { Product } from "@/generated/prisma/client";
import { z } from "zod";

/** `stockMilli`: Bestand bei Artikeln mit Bestandsfuehrung, sonst null (`serializeProducts` laedt ihn). */
export function serializeProduct(p: Product, stockMilli: number | null) {
  return {
    objectName: "Product" as const,
    id: p.id,
    name: p.name,
    description: p.description,
    articleNumber: p.articleNumber,
    unit: p.unit,
    netPriceCents: p.netPriceCents,
    priceIncludesTax: p.priceIncludesTax,
    taxRate: p.taxRate,
    taxCategory: p.taxCategory,
    differential: p.differential,
    ossCategory: p.ossCategory,
    gtin: p.gtin,
    trackStock: p.trackStock,
    stockMilli,
    minStockMilli: p.minStockMilli,
    defaultLocationId: p.defaultLocationId,
    isArchived: p.isArchived,
    createdAt: iso(p.createdAt),
    updatedAt: iso(p.updatedAt),
  };
}

export async function serializeProducts(orgId: string, rows: Product[]) {
  const totals = await trackedTotals(orgId, rows);
  return rows.map((p) => serializeProduct(p, totals.get(p.id) ?? null));
}


/** OpenAPI-Response-Schema (Phase 10, Task 4) — aus serializeProduct abgeleitet. */
export const productSchema = z.object({
  objectName: z.literal("Product"),
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  articleNumber: z.string().nullable(),
  unit: z.string(),
  netPriceCents: z.number().int().describe("Preis je Einheit in Cent; netto, bei priceIncludesTax der Endpreis"),
  priceIncludesTax: z.boolean().describe("true: netPriceCents ist der Endpreis (Kleinunternehmer § 19 UStG)"),
  taxRate: z.number().describe("Steuersatz in Prozent, bis zu 2 Nachkommastellen (z. B. 25.5)"),
  taxCategory: z.string(),
  differential: z.boolean(),
  ossCategory: z.string(),
  gtin: z.string().nullable(),
  trackStock: z.boolean(),
  stockMilli: z.number().int().nullable().describe("Bestand in 1/1000 Einheit (Summe aller Bewegungen); null ohne Bestandsfuehrung"),
  minStockMilli: z.number().int().nullable(),
  defaultLocationId: z.string().nullable(),
  isArchived: z.boolean(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
