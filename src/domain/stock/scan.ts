/**
 * Eingabe eines Handscanners (Tastatur mit Enter) oder von Hand: Code eines Lagerorts, Artikelnummer, EAN/GTIN oder
 * der Link aus einem QR-Etikett. Nur genaue Treffer der eigenen Organisation.
 */
import { dbInternal } from "@/lib/db";
import { gtinProblem, normalizeGtin } from "@/lib/gtin";

export interface ScanHit {
  kind: "PRODUCT" | "LOCATION";
  id: string;
  title: string;
  subtitle: string;
  href: string;
}

export const productStockPath = (id: string): string => `/lager/artikel/${id}`;
export const locationPath = (id: string): string => `/lager/orte/${id}`;

const LABEL_LINK = /\/lager\/(artikel|orte)\/([A-Za-z0-9]+)\/?(?:[?#].*)?$/;

export async function resolveScan(orgId: string, raw: string): Promise<ScanHit[]> {
  const input = raw.trim().slice(0, 300);
  if (!input) return [];
  const link = LABEL_LINK.exec(input);
  // Schreibweisen derselben GTIN: eine UPC-A (12) druckt und scannt sich als EAN-13 mit fuehrender Null.
  const digits = normalizeGtin(input);
  const gtins = gtinProblem(digits) === null ? [digits, digits.replace(/^0+/, ""), ...[12, 13, 14].map((n) => digits.replace(/^0+/, "").padStart(n, "0"))] : [];

  const productWhere = link ? (link[1] === "artikel" ? { id: link[2] } : null) : { OR: [{ articleNumber: { in: [input, input.toUpperCase()] } }, ...(gtins.length > 0 ? [{ gtin: { in: gtins } }] : [])] };
  const locationWhere = link ? (link[1] === "orte" ? { id: link[2] } : null) : { code: input.toUpperCase() };
  const [products, locations] = await Promise.all([
    productWhere ? dbInternal.product.findMany({ where: { orgId, ...productWhere }, select: { id: true, name: true, articleNumber: true }, take: 10 }) : [],
    locationWhere ? dbInternal.storageLocation.findMany({ where: { orgId, ...locationWhere }, select: { id: true, name: true, code: true }, take: 10 }) : [],
  ]);
  return [
    ...products.map((p): ScanHit => ({ kind: "PRODUCT", id: p.id, title: p.name, subtitle: `Artikel ${p.articleNumber ?? ""}`.trim(), href: productStockPath(p.id) })),
    ...locations.map((l): ScanHit => ({ kind: "LOCATION", id: l.id, title: l.name, subtitle: `Lagerort ${l.code}`, href: locationPath(l.id) })),
  ];
}
