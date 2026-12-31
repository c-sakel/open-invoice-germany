/** Zusammengestellte Ansichten fuer die Lagerseiten und die Artikelseite. */
import { dbInternal } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { isLow, recentMovements, stockLevel, type MovementRow } from "./levels";
import { listLocations } from "./locations";

export interface LocationOption {
  id: string;
  name: string;
  code: string;
}

export interface ProductStockView {
  product: { id: string; name: string; articleNumber: string | null; unit: string; trackStock: boolean; minStockMilli: number | null; defaultLocationId: string | null };
  totalMilli: number;
  low: boolean;
  /** Orte mit Bestand, `location` null = ohne Ort. */
  places: { location: LocationOption | null; milli: number }[];
  /** Aktive Lagerorte; leer = die Firma nutzt keine. */
  locations: LocationOption[];
  movements: MovementRow[];
}

export async function productStockView(orgId: string, productId: string): Promise<ProductStockView> {
  const product = await dbInternal.product.findFirst({
    where: { id: productId, orgId },
    select: { id: true, name: true, articleNumber: true, unit: true, trackStock: true, minStockMilli: true, defaultLocationId: true },
  });
  if (!product) throw new NotFoundError("Artikel nicht gefunden.");
  const [level, all, movements] = await Promise.all([stockLevel(orgId, productId), listLocations(orgId, { includeArchived: true }), recentMovements(orgId, productId)]);
  const pick = (l: (typeof all)[number]): LocationOption => ({ id: l.id, name: l.name, code: l.code });
  const byId = new Map(all.map((l) => [l.id, pick(l)]));
  return {
    product,
    totalMilli: level.totalMilli,
    low: isLow(product, level.totalMilli),
    places: level.byLocation.map((p) => ({ location: p.locationId ? (byId.get(p.locationId) ?? null) : null, milli: p.milli })).sort((a, b) => (a.location?.code ?? "~").localeCompare(b.location?.code ?? "~", "de")),
    locations: all.filter((l) => !l.isArchived).map(pick),
    movements,
  };
}
