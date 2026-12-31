/**
 * Bestand von Hand buchen: Zugang, Abgang, Zaehlen, Umlagern, Anfangsbestand. Bewegungen werden nur angelegt, nie
 * geaendert; ein Fehler wird durch eine weitere Bewegung (meist "Zaehlen") berichtigt.
 */
import { dbInternal } from "@/lib/db";
import { lockRow } from "@/lib/db-lock";
import { newUuid } from "@/lib/uuid";
import { fromMilli } from "@/lib/editor/parse";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { stockBookingSchema, type StockReason } from "@/schemas/stock";
import { stockLevel } from "./levels";
import type { Prisma } from "@/generated/prisma/client";

export interface StockBookingResult {
  /** Bestand des Artikels nach der Buchung. */
  totalMilli: number;
  /** Bestand am gebuchten Ort (Umlagern: am Zielort). */
  locationMilli: number;
  /** false: nichts zu buchen (Zaehlung stimmt mit dem Bestand ueberein) oder schon gebucht (gleicher Schluessel). */
  booked: boolean;
}

function isUniqueConflict(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === "P2002";
}

/** Aktiver Lagerort der Organisation; null bleibt null ("Ohne Ort"). */
async function resolveLocation(tx: Prisma.TransactionClient, orgId: string, id: string | null): Promise<string | null> {
  if (id === null) return null;
  const row = await tx.storageLocation.findFirst({ where: { id, orgId }, select: { id: true, isArchived: true } });
  if (!row) throw new NotFoundError("Lagerort nicht gefunden.");
  if (row.isArchived) throw new ValidationError("Der Lagerort ist archiviert.");
  return row.id;
}

export async function bookStock(orgId: string, productId: string, raw: unknown, opts: { actor: string; now?: Date }): Promise<StockBookingResult> {
  const input = stockBookingSchema.parse(raw);
  const now = opts.now ?? new Date();
  if (input.occurredAt && input.occurredAt.getTime() > now.getTime() + 24 * 60 * 60 * 1000) throw new ValidationError("Das Datum liegt in der Zukunft.");
  const dedupeKey = input.requestKey ? `HAND:${productId}:${input.requestKey}` : null;

  const run = () =>
    dbInternal.$transaction(async (tx): Promise<StockBookingResult> => {
      // Zaehlen und Umlagern rechnen mit dem aktuellen Bestand: gleichzeitige Handbuchungen nacheinander.
      await lockRow(tx, "Product", productId, orgId);
      const product = await tx.product.findFirst({ where: { id: productId, orgId }, select: { id: true, trackStock: true, defaultLocationId: true } });
      if (!product) throw new NotFoundError("Artikel nicht gefunden.");
      if (!product.trackStock) throw new ValidationError("Für diesen Artikel wird kein Lagerbestand geführt. Bitte zuerst am Artikel einschalten.");

      const locationId = await resolveLocation(tx, orgId, input.locationId === undefined ? product.defaultLocationId : input.locationId);
      const before = await stockLevel(orgId, productId, tx);
      const at = (id: string | null): number => before.byLocation.find((l) => l.locationId === id)?.milli ?? 0;
      if (dedupeKey && (await tx.stockMovement.findFirst({ where: { orgId, dedupeKey }, select: { id: true } }))) {
        return { totalMilli: before.totalMilli, locationMilli: at(input.type === "TRANSFER" ? input.toLocationId : locationId), booked: false };
      }

      const common = { orgId, productId, occurredAt: input.occurredAt ?? now, createdBy: opts.actor };
      const note = input.note || null;

      if (input.type === "TRANSFER") {
        const toLocationId = await resolveLocation(tx, orgId, input.toLocationId);
        if (toLocationId === locationId) throw new ValidationError("Bitte einen anderen Zielort wählen.");
        if (at(locationId) < input.quantityMilli) {
          throw new ValidationError(`Dort liegen laut Programm nur ${fromMilli(at(locationId))}. Bitte den Ort zuerst zählen.`);
        }
        const transferId = newUuid();
        await tx.stockMovement.create({ data: { ...common, locationId, quantityMilli: -input.quantityMilli, reason: "TRANSFER", note, transferId, dedupeKey } });
        await tx.stockMovement.create({ data: { ...common, locationId: toLocationId, quantityMilli: input.quantityMilli, reason: "TRANSFER", note, transferId } });
        return { totalMilli: before.totalMilli, locationMilli: at(toLocationId) + input.quantityMilli, booked: true };
      }

      let quantityMilli: number;
      let reason: StockReason;
      let text = note;
      if (input.type === "COUNT") {
        quantityMilli = input.quantityMilli - at(locationId);
        if (quantityMilli === 0) return { totalMilli: before.totalMilli, locationMilli: input.quantityMilli, booked: false };
        // Die allererste Bewegung ist der Anfangsbestand, danach ist es eine Korrektur.
        reason = (await tx.stockMovement.findFirst({ where: { orgId, productId }, select: { id: true } })) ? "CORRECTION" : "INITIAL";
        text = [`Gezählt: ${fromMilli(input.quantityMilli)} (vorher ${fromMilli(at(locationId))})`, note].filter(Boolean).join(" · ");
      } else {
        quantityMilli = input.type === "RECEIPT" ? input.quantityMilli : -input.quantityMilli;
        reason = input.type;
      }
      await tx.stockMovement.create({ data: { ...common, locationId, quantityMilli, reason, note: text, dedupeKey } });
      return { totalMilli: before.totalMilli + quantityMilli, locationMilli: at(locationId) + quantityMilli, booked: true };
    });

  try {
    return await run();
  } catch (e) {
    // Zweimal gleichzeitig abgesendet: der zweite Lauf findet die Buchung und meldet sie als schon erledigt.
    if (dedupeKey && isUniqueConflict(e)) return run();
    throw e;
  }
}
