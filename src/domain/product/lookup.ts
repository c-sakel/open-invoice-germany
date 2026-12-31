import { prisma, ciContains } from "@/lib/db";
import { trackedTotals } from "@/domain/stock/levels";
import { PRODUCT_OPTIONS_LIMIT } from "@/lib/editor/constants";
import { lookupQuerySchema } from "@/schemas/lookup";

/** Felder, die der Editor beim Auswaehlen eines Artikels uebernimmt. */
const EDITOR_PRODUCT_SELECT = {
  id: true,
  name: true,
  description: true,
  unit: true,
  netPriceCents: true,
  priceIncludesTax: true,
  taxRate: true,
  taxCategory: true,
  articleNumber: true,
  trackStock: true,
} as const;

/** Haengt den Bestand an, nur bei Artikeln mit Bestandsfuehrung ("noch 12 Stk" in der Auswahl). */
async function withStock<T extends { id: string; trackStock: boolean }>(orgId: string, rows: T[]) {
  const totals = await trackedTotals(orgId, rows);
  return rows.map(({ trackStock, ...r }) => ({ ...r, stockMilli: trackStock ? (totals.get(r.id) ?? 0) : null }));
}

/** Artikel fuer die Auswahl beim Oeffnen eines Editors; ab `PRODUCT_OPTIONS_LIMIT` sucht der Editor auf dem Server. */
export async function loadEditorProducts(orgId: string) {
  return withStock(orgId, await prisma.product.findMany({ where: { orgId, isArchived: false }, select: EDITOR_PRODUCT_SELECT, orderBy: { name: "asc" }, take: PRODUCT_OPTIONS_LIMIT }));
}

/** Produktsuche fuer den Belegeditor (nur aktive Produkte der Organisation). */
export async function lookupProducts(orgId: string, raw: unknown) {
  const { q, limit, ids, bestand } = lookupQuerySchema.parse(raw);
  const byIds = ids && ids.length > 0;
  const rows = await prisma.product.findMany({
    where: {
      orgId,
      // Der ids-Zweig loest auch Archivierte auf (Label gewaehlter Eintraege); die Suche q nie.
      ...(byIds ? { id: { in: ids } } : { isArchived: false }),
      ...(bestand ? { trackStock: true } : {}),
      ...(q ? { OR: [{ name: ciContains(q) }, { articleNumber: ciContains(q) }] } : {}),
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: limit,
    select: { ...EDITOR_PRODUCT_SELECT, isArchived: true },
  });
  return withStock(orgId, rows);
}
