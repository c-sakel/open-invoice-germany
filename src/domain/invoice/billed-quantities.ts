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
import { noteLinesOfSource, type NoteSourceLine, type NoteSourceType } from "@/domain/delivery-note/source-lines";
import { chunkIds } from "@/lib/id-filter";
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

/**
 * Je Position eines Belegs (Angebot/AB oder Rechnung) die per Teilrechnung berechnete Menge: direkt und ueber seine
 * Lieferscheine. `noteLines` sind alle Lieferscheinpositionen dazu.
 */
export async function billedOfSource(orgId: string, type: NoteSourceType, lines: readonly NoteSourceLine[], db: Db = dbInternal) {
  const noteLines = await noteLinesOfSource(db, orgId, type, lines);
  const sourceOf = new Map([...lines.map((l) => [l.id, l.id] as const), ...noteLines.map((l) => [l.id, l.sourceLineId] as const)]);
  const milli = new Map<string, number>();
  for (const chunk of chunkIds([...sourceOf.keys()])) {
    const rows = await db.invoiceLine.findMany({
      where: { sourceLineId: { in: chunk }, invoice: { orgId, type: "PARTIAL", status: { not: "CANCELLED" } } },
      select: { sourceLineId: true, quantityMilli: true },
    });
    for (const r of rows) {
      const id = sourceOf.get(r.sourceLineId as string) as string;
      milli.set(id, (milli.get(id) ?? 0) + r.quantityMilli);
    }
  }
  return { milli, noteLines };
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
