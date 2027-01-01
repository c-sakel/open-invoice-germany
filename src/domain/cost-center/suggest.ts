/**
 * Vorschlag für die Kostenstelle eines Eingangsbelegs: erst die der zugehörigen regelmäßigen Ausgabe, sonst die letzte
 * Zuordnung desselben Lieferanten. Zugeordnet wird nie von selbst.
 */
import { dbInternal } from "@/lib/db";
import { contradictingName, contradictingSupplier, SUPPLIER_KEY_KINDS, SUPPLIER_KEY_SELECT, supplierKeysOf } from "@/domain/incoming/supplier-keys";

/** So viele der zuletzt eingegangenen Belege mit Kostenstelle werden verglichen. */
const HISTORY_SCAN = 500;

export async function suggestCostCenter(orgId: string, incomingId: string): Promise<string | null> {
  const row = await dbInternal.incomingInvoice.findFirst({
    where: { id: incomingId, orgId },
    select: { ...SUPPLIER_KEY_SELECT, expenseOccurrence: { select: { expense: { select: { costCenter: { select: { id: true, archivedAt: true } } } } } } },
  });
  if (!row) return null;
  const fixed = row.expenseOccurrence?.expense.costCenter;
  if (fixed && fixed.archivedAt === null) return fixed.id;
  const mine = supplierKeysOf(row);
  const earlier = await dbInternal.incomingInvoice.findMany({
    where: { orgId, id: { not: incomingId }, costCenter: { is: { archivedAt: null } }, status: { not: "REJECTED" } },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take: HISTORY_SCAN,
    select: { ...SUPPLIER_KEY_SELECT, costCenterId: true },
  });
  const candidates = earlier.map((r) => ({ costCenterId: r.costCenterId, ...supplierKeysOf(r) })).filter((r) => !contradictingSupplier(mine.keys, r.keys));
  // Das stärkste Merkmal zählt zuerst: derselbe Kontakt vor derselben IBAN vor demselben Namen.
  for (const kind of SUPPLIER_KEY_KINDS) {
    const hit = candidates.find((c) => mine.keys[kind] !== undefined && c.keys[kind] === mine.keys[kind] && (kind !== "IBAN" || !contradictingName(mine.name, c.name)));
    if (hit) return hit.costCenterId;
  }
  return null;
}
