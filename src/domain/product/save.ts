/**
 * Anlegen/Aendern eines Produkts — EINZIGE Domain-Funktion fuer Server-Actions
 * (`saveProduct`/`createProductInline`, src/app/actions/masterdata.ts), MCP-Tools
 * (`upsert_product`/`update_product`, src/mcp/tools/products.ts) und die REST-API
 * (POST/PATCH /api/v1/Product). Fix-Runde 1 zu Phase 10 Task 2 (Koordinator-Ruling a,
 * 2026-09-04): ersetzt die bisher dreifach duplizierte Anlage-/Aenderungslogik.
 *
 * `updateProduct` folgt PATCH-Semantik wie `updateCustomer`
 * (src/domain/customer/save.ts) — siehe dort fuer die ausfuehrliche Begruendung.
 */
import { dbInternal } from "@/lib/db";
import { productSchema, type ProductInput } from "@/schemas";
import { assignArticleNumber } from "@/domain/numbering/ranges";
import { effectiveTaxScheme } from "@/lib/small-business";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { normalizeGtin } from "@/lib/gtin";
import { assertAllowedTaxRates } from "@/domain/settings/tax-rates";
import type { Prisma, Product } from "@/generated/prisma/client";
import { recordCreated, recordedChange, recordedTx } from "@/domain/audit/record";

function toCreateData(v: ProductInput) {
  return {
    name: v.name,
    description: v.description ?? null,
    articleNumber: v.articleNumber ?? null,
    unit: v.unit,
    netPriceCents: v.netPriceCents,
    taxRate: v.taxRate,
    taxCategory: v.taxCategory,
    differential: v.differential,
    // undefined -> DB-Default NONE
    ossCategory: v.ossCategory,
    gtin: v.gtin ? normalizeGtin(v.gtin) : null,
    trackStock: v.trackStock ?? false,
    minStockMilli: v.minStockMilli ?? null,
    defaultLocationId: v.defaultLocationId || null,
  };
}

/** Standard-Lagerort: aktiver Ort derselben Organisation (sonst koennte eine fremde Id gespeichert werden). */
async function assertDefaultLocation(db: Prisma.TransactionClient, orgId: string, id: string | null | undefined, current?: string | null): Promise<void> {
  if (!id || id === current) return;
  if (!(await db.storageLocation.findFirst({ where: { id, orgId, isArchived: false }, select: { id: true } }))) throw new ValidationError("Lagerort nicht gefunden oder archiviert.");
}

async function isSmallBusiness(tx: Prisma.TransactionClient, orgId: string): Promise<boolean> {
  const org = await tx.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true, defaultTaxScheme: true } });
  return org !== null && effectiveTaxScheme(org) === "KLEINUNTERNEHMER";
}

/** Legt ein Produkt in einer bestehenden Transaktion an (Artikelnummer per Nummernkreis, falls leer).
 *  Die Steuersatz-Freigabe prueft der Aufrufer. `actor: null`: der Aufrufer protokolliert selbst. */
export async function createProductWithinTx(tx: Prisma.TransactionClient, orgId: string, v: ProductInput, actor: string | null = "system"): Promise<Product> {
  const data = toCreateData(v);
  await assertDefaultLocation(tx, orgId, data.defaultLocationId);
  // Kleinunternehmer pflegen Endpreise; eine ausdrueckliche Angabe gewinnt.
  const priceIncludesTax = v.priceIncludesTax ?? (await isSmallBusiness(tx, orgId));
  const articleNumber = data.articleNumber ?? (await assignArticleNumber(tx, orgId));
  const created = await tx.product.create({ data: { ...data, priceIncludesTax, articleNumber, orgId } });
  if (actor !== null) await recordCreated(tx, { orgId, actor }, "PRODUCT", created.id);
  return created;
}

/** Legt ein neues Produkt an. Artikelnummer per Nummernkreis (PRODUCT), sofern im Input
 *  nicht bereits gesetzt (§34). */
export async function createProduct(orgId: string, rawInput: unknown, actor: string = "system"): Promise<Product> {
  const v = productSchema.parse(rawInput);
  // Ausserhalb der Transaktion: die Pruefung liest nur DocumentSettings (keine
  // Produktzeile), ein Produkt-Race gegen diese eine Zeile gibt es nicht — anders als bei
  // Beleg-Positionen entsteht hier keine TOCTOU-Luecke, die etwas Falsches persistiert.
  await assertAllowedTaxRates(dbInternal, orgId, [v.taxRate]);
  return recordedTx(orgId, (tx) => createProductWithinTx(tx, orgId, v, actor));
}

/** Kategorie zum Steuersatz, wenn die Eingabe keine kennt (Formular, MCP): bei 0 % bleibt eine
 *  gespeicherte 0-%-Kategorie (AE, K, G, E, O) erhalten, sonst gilt Z. */
export function categoryForRate(taxRate: number, stored?: string | null): string {
  if (taxRate !== 0) return "S";
  return stored && stored !== "S" ? stored : "Z";
}

const NULLABLE_ON_EMPTY = new Set(["description", "articleNumber", "gtin", "minStockMilli", "defaultLocationId"]);

export async function updateProduct(orgId: string, id: string, rawInput: unknown, actor: string = "system"): Promise<Product> {
  const raw = rawInput && typeof rawInput === "object" ? (rawInput as Record<string, unknown>) : {};
  const v = productSchema.partial().parse(raw);

  const existing = await dbInternal.product.findFirst({ where: { id, orgId } });
  if (!existing) throw new NotFoundError("Produkt nicht gefunden.");

  // Ausserhalb der Transaktion (wie createProduct oben): reiner Settings-Read, kein
  // Race gegen die zu aendernde Zeile selbst — `existing.taxRate` ist bereits gelesen.
  if ("taxRate" in raw && v.taxRate !== undefined) {
    await assertAllowedTaxRates(dbInternal, orgId, [v.taxRate], { existing: [existing.taxRate] });
  }

  await assertDefaultLocation(dbInternal, orgId, v.defaultLocationId, existing.defaultLocationId);

  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    if (!(key in v)) continue;
    let value = (v as Record<string, unknown>)[key];
    if (NULLABLE_ON_EMPTY.has(key)) value = value ?? null;
    if (key === "gtin" && typeof value === "string") value = normalizeGtin(value) || null;
    if (key === "defaultLocationId") value = value || null;
    patch[key] = value;
  }
  return recordedChange({ orgId, actor }, { table: "PRODUCT", where: { id: existing.id } }, (tx) => tx.product.update({ where: { id: existing.id }, data: patch }));
}
