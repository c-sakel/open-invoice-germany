/**
 * Restmengen einer Angebots-/AB-/Rechnungsposition: bestellte Menge minus bereits
 * gelieferte Menge (Summe ueber nicht-stornierte Lieferscheine). Grundlage fuer die
 * Teillieferung (src/domain/document/convert.ts).
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { lockRows } from "@/lib/db-lock";
import { noteLinesOfSource } from "@/domain/delivery-note/source-lines";

export class OverDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OverDeliveryError";
  }
}

// Wie ensure.ts: Aufrufer koennen entweder den globalen Client oder einen
// Transaktions-Client uebergeben, damit Laden + Pruefung wahlweise INNERHALB einer
// laufenden $transaction laufen koennen (Fix-Runde 2, W1 — Race unter Postgres
// READ COMMITTED sonst zwischen Lesen und Schreiben, siehe LIMITATIONEN.md).
type Db = PrismaClient | Prisma.TransactionClient;

export type DeliverySourceType = "QUOTE" | "INVOICE";

export interface SourceLine {
  id: string;
  description: string;
  unit: string;
  articleNumber: string | null;
  productId: string | null;
  quantityMilli: number;
  unitNetPriceCents: number;
  taxRate: number;
}

export interface RemainingQuantity {
  sourceLineId: string;
  description: string;
  unit: string;
  orderedMilli: number;
  deliveredMilli: number;
  remainingMilli: number;
}

/** Laedt die Quellpositionen (QuoteLine bzw. InvoiceLine) mandantengeprueft. */
export async function loadSourceLines(
  orgId: string,
  sourceType: DeliverySourceType,
  sourceId: string,
  db: Db = dbInternal,
): Promise<{ customerId: string; lines: SourceLine[] }> {
  if (sourceType === "QUOTE") {
    const q = await db.quote.findFirst({
      where: { id: sourceId, orgId },
      include: { lines: { orderBy: { position: "asc" } } },
    });
    if (!q) throw new NotFoundError(`Angebot/Auftragsbestaetigung ${sourceId} nicht gefunden.`);
    return {
      customerId: q.customerId,
      // W3 (Fix-Welle): nur ITEM-Zeilen sind lieferbare Positionen — HEADING/TEXT/
      // SUBTOTAL tragen keine Menge und duerfen keine Lieferschein-Restmenge erzeugen (§8).
      lines: q.lines
        .filter((l) => l.lineType === "ITEM")
        .map((l) => ({ id: l.id, description: l.description, unit: l.unit, articleNumber: l.articleNumber, productId: l.productId, quantityMilli: l.quantityMilli, unitNetPriceCents: l.unitNetPriceCents, taxRate: l.taxRate })),
    };
  }
  const inv = await db.invoice.findFirst({
    where: { id: sourceId, orgId },
    include: { lines: { orderBy: { position: "asc" } } },
  });
  if (!inv) throw new NotFoundError(`Rechnung ${sourceId} nicht gefunden.`);
  return {
    customerId: inv.customerId,
    // W3: siehe oben.
    lines: inv.lines
      .filter((l) => l.lineType === "ITEM")
      .map((l) => ({ id: l.id, description: l.description, unit: l.unit, articleNumber: l.articleNumber, productId: l.productId, quantityMilli: l.quantityMilli, unitNetPriceCents: l.unitNetPriceCents, taxRate: l.taxRate })),
  };
}

// Nur Lieferscheine, die tatsaechlich "unterwegs" oder angekommen sind, zaehlen als geliefert.
// DRAFT (Formular-Zwischenspeicherung, Task 5) ist noch kein wirksamer Beleg und CANCELLED
// ist storniert — beide zaehlen NICHT mit (nicht nur "!= CANCELLED", sonst wuerde ein
// DRAFT-Duplikat faelschlich die Restmenge reduzieren).
const DELIVERED_STATUSES = ["CREATED", "SENT", "DELIVERED"];

/**
 * Restmenge je Quellposition: bestellte Menge minus die Summe der DeliveryNoteLine-Mengen
 * ueber alle wirksamen Lieferscheine (status CREATED/SENT/DELIVERED) derselben Organisation
 * mit passender sourceLineId. `db` optional als Transaktions-Client (siehe loadSourceLines).
 */
export async function remainingQuantities(orgId: string, sourceType: DeliverySourceType, sourceId: string, db: Db = dbInternal): Promise<RemainingQuantity[]> {
  const { lines } = await loadSourceLines(orgId, sourceType, sourceId, db);
  const deliveredMap = new Map<string, number>();
  for (const l of await noteLinesOfSource(db, orgId, sourceType, lines.map((line) => ({ ...line, docId: sourceId })))) {
    if (!DELIVERED_STATUSES.includes(l.deliveryNote.status)) continue;
    deliveredMap.set(l.sourceLineId, (deliveredMap.get(l.sourceLineId) ?? 0) + l.quantityMilli);
  }

  return lines.map((l) => {
    const deliveredMilli = deliveredMap.get(l.id) ?? 0;
    return {
      sourceLineId: l.id,
      description: l.description,
      unit: l.unit,
      orderedMilli: l.quantityMilli,
      deliveredMilli,
      remainingMilli: l.quantityMilli - deliveredMilli,
    };
  });
}

/** Wirft OverDeliveryError, wenn eine angeforderte Menge die Restmenge uebersteigt. Menge 0 = Position weglassen. */
export function assertNoOverDelivery(
  remaining: RemainingQuantity[],
  requested: Array<{ sourceLineId: string; quantityMilli: number }>,
): void {
  const byId = new Map(remaining.map((r) => [r.sourceLineId, r]));
  for (const req of requested) {
    if (req.quantityMilli === 0) continue;
    const r = byId.get(req.sourceLineId);
    if (!r) throw new OverDeliveryError(`Quellposition ${req.sourceLineId} unbekannt.`);
    if (req.quantityMilli > r.remainingMilli) {
      throw new OverDeliveryError(
        `Menge ${req.quantityMilli} ueberschreitet die Restmenge ${r.remainingMilli} fuer Position "${r.description}".`,
      );
    }
  }
}

/**
 * Harte Restmengenpruefung fuer Lieferscheine, die wirksam werden (Anlage ohne Entwurf,
 * DRAFT -> CREATED): sperrt alle beteiligten Quellen (Zeilensperre, 17b) und prueft je
 * Quelle die Restmenge. Lieferschein-Entwuerfe zaehlen nie als geliefert; ein bereits
 * wirksamer Lieferschein, der selbst geprueft wird, darf hier noch nicht mitgezaehlt sein
 * (Aufrufer: vor dem Statuswechsel bzw. vor dem Anlegen).
 */
export async function assertSourceQuantitiesWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  lines: { sourceType?: string | null; sourceId?: string | null; sourceLineId?: string | null; quantityMilli: number }[],
): Promise<void> {
  const bySource = new Map<string, { sourceType: DeliverySourceType; sourceId: string; requested: { sourceLineId: string; quantityMilli: number }[] }>();
  for (const l of lines) {
    if (!l.sourceLineId || !l.sourceId) continue;
    if (l.sourceType !== "QUOTE" && l.sourceType !== "INVOICE") continue;
    const key = `${l.sourceType}\u0000${l.sourceId}`;
    const entry = bySource.get(key) ?? { sourceType: l.sourceType, sourceId: l.sourceId, requested: [] };
    entry.requested.push({ sourceLineId: l.sourceLineId, quantityMilli: l.quantityMilli });
    bySource.set(key, entry);
  }
  if (bySource.size === 0) return;
  await lockRows(
    tx,
    orgId,
    [...bySource.values()].map((s) => ({ table: s.sourceType === "QUOTE" ? ("Quote" as const) : ("Invoice" as const), id: s.sourceId })),
  );
  for (const s of bySource.values()) {
    const remaining = await remainingQuantities(orgId, s.sourceType, s.sourceId, tx);
    // Mehrere Zeilen derselben Quellposition addieren sich.
    const sums = new Map<string, number>();
    for (const r of s.requested) sums.set(r.sourceLineId, (sums.get(r.sourceLineId) ?? 0) + r.quantityMilli);
    assertNoOverDelivery(remaining, [...sums].map(([sourceLineId, quantityMilli]) => ({ sourceLineId, quantityMilli })));
  }
}
