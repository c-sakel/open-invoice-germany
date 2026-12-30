/**
 * Bereits abgerechnete Mengen je Quellposition einer Teilrechnung (Phase 5, mode
 * POSITIONS/QUANTITIES) — analog `remainingQuantities` (src/domain/delivery-note/
 * quantities.ts), aber gegen `InvoiceLine.sourceLineId` statt `DeliveryNoteLine.
 * sourceLineId` gezaehlt.
 *
 * Zaehlen ALLE nicht-stornierten Teilrechnungen (type PARTIAL) mit passendem
 * sourceType/sourceId — auch DRAFT (Ruling Task-2-Facts: anders als bei Lieferscheinen
 * zaehlt hier bereits der Entwurf, weil eine Teilrechnung sofort eine feste Menge
 * gegen die Quelle "reserviert"; erst ein Storno gibt die Menge wieder frei).
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { loadSourceLines } from "@/domain/delivery-note/quantities";
import { chainUsage, loadQuoteChains } from "@/domain/invoice/chain-billing";
import { deliveryNotePartials } from "@/domain/invoice/quote-billing";
import { NotFoundError } from "@/domain/errors";

type Db = PrismaClient | Prisma.TransactionClient;

/** Quellpositionstyp einer Teilrechnung (Invoice.sourceType) — QUOTE oder DELIVERY_NOTE
 * (anders als DeliverySourceType in delivery-note/quantities.ts, die QUOTE/INVOICE kennt —
 * eine Teilrechnung kann nicht "aus einer Rechnung heraus" angelegt werden). */
export type PartialSourceType = "QUOTE" | "DELIVERY_NOTE";

/**
 * Liefert je Quellposition (`InvoiceLine.sourceLineId`) die Summe der bereits per
 * Teilrechnung abgerechneten Menge. `db` optional als Transaktions-Client, damit der
 * Aufruf innerhalb derselben Transaktion wie die neue Teilrechnung laufen kann.
 */
export async function billedQuantities(
  orgId: string,
  sourceType: PartialSourceType,
  sourceId: string,
  db: Db = dbInternal,
): Promise<Map<string, number>> {
  const rows = await db.invoiceLine.groupBy({
    by: ["sourceLineId"],
    where: {
      sourceLineId: { not: null },
      invoice: { orgId, sourceType, sourceId, type: "PARTIAL", status: { not: "CANCELLED" } },
    },
    _sum: { quantityMilli: true },
  });
  return new Map(rows.filter((r) => r.sourceLineId != null).map((r) => [r.sourceLineId as string, r._sum.quantityMilli ?? 0]));
}

/** Wie `billedQuantities`, bei einem Angebot zusaetzlich mit den Mengen, die ueber seine Lieferscheine berechnet sind. */
export async function billedQuantitiesAllPaths(orgId: string, sourceType: PartialSourceType, sourceId: string, db: Db = dbInternal): Promise<Map<string, number>> {
  const billed = await billedQuantities(orgId, sourceType, sourceId, db);
  if (sourceType !== "QUOTE") return billed;
  const quoteLines = await db.quoteLine.findMany({ where: { quoteId: sourceId, quote: { orgId } }, select: { id: true } });
  const { quoteLineByNoteLine, partials } = await deliveryNotePartials(db, orgId, quoteLines.map((l) => l.id));
  const rows = await db.invoiceLine.findMany({
    where: { invoiceId: { in: partials.map((p) => p.id) }, sourceLineId: { in: [...quoteLineByNoteLine.keys()] } },
    select: { sourceLineId: true, quantityMilli: true },
  });
  for (const r of rows) {
    const id = quoteLineByNoteLine.get(r.sourceLineId as string) as string;
    billed.set(id, (billed.get(id) ?? 0) + r.quantityMilli);
  }
  return billed;
}

export interface BilledLineDetail {
  sourceLineId: string;
  description: string;
  unit: string;
  orderedMilli: number;
  billedMilli: number;
  remainingMilli: number;
}

/**
 * Task 4: je Quellposition (ITEM-Zeilen eines Angebots/einer AB) bestellte, bereits per
 * Teilrechnung abgerechnete und verbleibende Menge — Grundlage fuer den Positions-/
 * Mengen-Dialog von `ConvertMenu` (GET /api/documents/[id]/billing). Nutzt `loadSourceLines`
 * (src/domain/delivery-note/quantities.ts) zur Vermeidung einer zweiten Quellpositions-
 * Ladefunktion; wirft `NotFoundError`, wenn die Quelle nicht (mandantengeprueft) existiert.
 */
export async function billedLineDetails(orgId: string, sourceId: string, db: Db = dbInternal): Promise<BilledLineDetail[]> {
  const { lines } = await loadSourceLines(orgId, "QUOTE", sourceId, db);
  // Auch Mengen, die ueber das Angebot bzw. eine AB derselben Kette berechnet sind, stehen nicht mehr zur Wahl.
  const [chain] = await loadQuoteChains(db, orgId, [sourceId]);
  const billed = (chain && chainUsage(chain, sourceId)?.billedMilli) ?? new Map<string, number>();
  return lines.map((l) => {
    const billedMilli = billed.get(l.id) ?? 0;
    return {
      sourceLineId: l.id,
      description: l.description,
      unit: l.unit,
      orderedMilli: l.quantityMilli,
      billedMilli,
      remainingMilli: l.quantityMilli - billedMilli,
    };
  });
}

export interface BilledLineDetailWithPrice extends BilledLineDetail {
  /** B11 (Fix-Welle): null, wenn die Quellzeile keinen Preis traegt (Lieferschein ohne
   * `showPrices`) — steuert, ob der Positions-/Mengen-Dialog fuer diese Zeile Anteils-
   * Modi (PERCENT/NET_AMOUNT/GROSS_AMOUNT) anbieten darf. */
  unitNetPriceCents: number | null;
}

/**
 * B11 (Fix-Welle): Einstiegspunkt „Teilrechnung" auf der Lieferschein-Detailseite —
 * `loadSourceLines` (src/domain/delivery-note/quantities.ts) kennt DELIVERY_NOTE nicht
 * als Quelltyp (nur QUOTE/INVOICE fuer die Teillieferung), deshalb hier eine eigene,
 * schlanke Ladefunktion direkt auf `DeliveryNoteLine`. Gibt zusaetzlich `unitNetPriceCents`
 * zurueck, damit die UI Anteils-Modi nur anbietet, wenn ALLE Zeilen einen Preis tragen
 * (die Domain-Pruefung selbst bleibt in `assertAllLinesPriced`, B12 — das hier ist nur
 * die Anzeige-Vorabinformation, keine zweite Quelle der Wahrheit).
 */
export async function billedLineDetailsForDeliveryNote(orgId: string, sourceId: string, db: Db = dbInternal): Promise<BilledLineDetailWithPrice[]> {
  const n = await db.deliveryNote.findFirst({ where: { id: sourceId, orgId }, include: { lines: { orderBy: { position: "asc" } } } });
  if (!n) throw new NotFoundError(`Lieferschein ${sourceId} nicht gefunden.`);
  const billed = await billedQuantities(orgId, "DELIVERY_NOTE", sourceId, db);
  return n.lines.map((l) => {
    const billedMilli = billed.get(l.id) ?? 0;
    return {
      sourceLineId: l.id,
      description: l.description,
      unit: l.unit,
      orderedMilli: l.quantityMilli,
      billedMilli,
      remainingMilli: l.quantityMilli - billedMilli,
      unitNetPriceCents: l.unitNetPriceCents,
    };
  });
}
