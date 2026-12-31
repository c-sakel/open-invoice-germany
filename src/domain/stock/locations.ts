/**
 * Lagerorte: flache Liste, Code je Firma eindeutig. Geloescht wird nie (Bewegungen verweisen darauf), nur archiviert.
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { fromMilli } from "@/lib/editor/parse";
import { locationSeries } from "@/lib/label/location-code";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { locationCodeSchema, locationSeriesSchema, storageLocationSchema } from "@/schemas/stock";
import { chunkIds } from "@/lib/id-filter";
import type { StorageLocation } from "@/generated/prisma/client";

export async function listLocations(orgId: string, opts: { includeArchived?: boolean } = {}): Promise<StorageLocation[]> {
  return dbInternal.storageLocation.findMany({ where: { orgId, ...(opts.includeArchived ? {} : { isArchived: false }) }, orderBy: [{ code: "asc" }] });
}

export async function getLocation(orgId: string, id: string): Promise<StorageLocation> {
  const row = await dbInternal.storageLocation.findFirst({ where: { id, orgId } });
  if (!row) throw new NotFoundError("Lagerort nicht gefunden.");
  return row;
}

/** Was an einem Ort liegt: Artikel mit Menge ungleich 0, nach Name (`null` = ohne Ort). */
export async function locationContents(orgId: string, locationId: string | null) {
  const sums = await dbInternal.stockMovement.groupBy({ by: ["productId"], where: { orgId, locationId }, _sum: { quantityMilli: true } });
  const milli = new Map(sums.flatMap((s) => (s._sum.quantityMilli ? [[s.productId, s._sum.quantityMilli] as const] : [])));
  const products = [];
  for (const chunk of chunkIds([...milli.keys()])) {
    products.push(...(await dbInternal.product.findMany({ where: { orgId, id: { in: chunk } }, select: { id: true, name: true, articleNumber: true, unit: true } })));
  }
  return products.map((p) => ({ ...p, milli: milli.get(p.id) ?? 0 })).sort((a, b) => a.name.localeCompare(b.name, "de"));
}

/** Zahl der Artikel mit Bestand je Ort, fuer die Ortsliste. */
export async function locationCounts(orgId: string): Promise<Map<string, number>> {
  const sums = await dbInternal.stockMovement.groupBy({ by: ["locationId", "productId"], where: { orgId, locationId: { not: null } }, _sum: { quantityMilli: true } });
  const out = new Map<string, number>();
  for (const s of sums) if (s.locationId && s._sum.quantityMilli) out.set(s.locationId, (out.get(s.locationId) ?? 0) + 1);
  return out;
}

async function assertCodesFree(tx: Parameters<Parameters<typeof dbInternal.$transaction>[0]>[0], orgId: string, codes: readonly string[], exceptId?: string): Promise<void> {
  const taken = await tx.storageLocation.findFirst({ where: { orgId, code: { in: [...codes] }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { code: true, name: true, isArchived: true } });
  if (taken) throw new ValidationError(`Den Code ${taken.code} gibt es schon (${taken.name}${taken.isArchived ? ", archiviert" : ""}).`);
}

export async function saveLocation(orgId: string, id: string | null, raw: unknown): Promise<StorageLocation> {
  const v = storageLocationSchema.parse(raw);
  const data = { name: v.name, code: v.code, note: v.note || null };
  return dbInternal.$transaction(async (tx) => {
    await lockOrganization(tx, orgId);
    if (id && !(await tx.storageLocation.findFirst({ where: { id, orgId }, select: { id: true } }))) throw new NotFoundError("Lagerort nicht gefunden.");
    await assertCodesFree(tx, orgId, [v.code], id ?? undefined);
    return id ? tx.storageLocation.update({ where: { id }, data }) : tx.storageLocation.create({ data: { ...data, orgId } });
  });
}

/** Legt eine Reihe an, alle oder keine. */
export async function createLocationSeries(orgId: string, raw: unknown): Promise<{ count: number; first: string; last: string }> {
  const v = locationSeriesSchema.parse(raw);
  const rows = locationSeries(v).map((r) => ({ ...r, code: locationCodeSchema.parse(r.code), orgId }));
  await dbInternal.$transaction(async (tx) => {
    await lockOrganization(tx, orgId);
    await assertCodesFree(tx, orgId, rows.map((r) => r.code));
    await tx.storageLocation.createMany({ data: rows });
  });
  return { count: rows.length, first: rows[0].code, last: rows[rows.length - 1].code };
}

/** Archivieren nur, wenn dort nichts mehr liegt; der Ort entfaellt als Standardort. */
export async function setLocationArchived(orgId: string, id: string, archived: boolean): Promise<void> {
  await getLocation(orgId, id);
  if (archived) {
    const contents = await locationContents(orgId, id);
    if (contents.length > 0) {
      const shown = contents.slice(0, 3).map((c) => `${c.name} (${fromMilli(c.milli)})`).join(", ");
      throw new ValidationError(`Hier liegt noch etwas: ${shown}${contents.length > 3 ? ` und ${contents.length - 3} weitere` : ""}. Bitte zuerst umlagern oder zählen.`);
    }
  }
  await dbInternal.$transaction(async (tx) => {
    await tx.storageLocation.updateMany({ where: { id, orgId }, data: { isArchived: archived } });
    if (archived) await tx.product.updateMany({ where: { orgId, defaultLocationId: id }, data: { defaultLocationId: null } });
  });
}
