"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { fromMilli, toMilli } from "@/lib/editor/parse";
import { unitLabel } from "@/lib/units";
import { prisma } from "@/lib/db";
import { bookStock } from "@/domain/stock/book";
import { createLocationSeries, saveLocation, setLocationArchived } from "@/domain/stock/locations";
import { resolveScan, type ScanHit } from "@/domain/stock/scan";
import { updateProduct } from "@/domain/product/save";
import type { ActionResult } from "./result";
import { actionError } from "./action-error";

function refresh(): void {
  // Menuepunkt "Lager" und Spalten haengen am Bestand, deshalb die ganze Oberflaeche.
  revalidatePath("/", "layout");
}

const bookingFormSchema = z.object({
  productId: z.string().min(1, "Bitte einen Artikel wählen."),
  type: z.enum(["RECEIPT", "ISSUE", "COUNT", "TRANSFER"]),
  quantity: z.string().max(30),
  locationId: z.string().nullable().optional(),
  toLocationId: z.string().nullable().optional(),
  note: z.string().optional(),
  requestKey: z.string(),
});
export type BookingForm = z.input<typeof bookingFormSchema>;

/** Bucht Zugang, Abgang, Zaehlung oder Umlagerung; die Menge kommt so, wie sie getippt wurde ("12" oder "2,5"). */
export async function bookStockAction(raw: BookingForm): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    const actor = await requireSessionActor();
    const { productId, quantity, type, toLocationId, ...rest } = bookingFormSchema.parse(raw);
    const quantityMilli = toMilli(quantity);
    if (quantityMilli === null) return { ok: false, error: "Bitte eine Menge eingeben, zum Beispiel 12 oder 2,5." };
    const res = await bookStock(org.id, productId, { ...rest, type, quantityMilli, ...(type === "TRANSFER" ? { toLocationId: toLocationId ?? null } : {}) }, { actor });
    const product = await prisma.product.findFirst({ where: { id: productId, orgId: org.id }, select: { unit: true } });
    refresh();
    const now = `${fromMilli(res.totalMilli)} ${unitLabel(product?.unit ?? "C62")}`;
    if (type === "TRANSFER") return { ok: true, message: `Umgelagert. Am neuen Ort liegen jetzt ${fromMilli(res.locationMilli)} ${unitLabel(product?.unit ?? "C62")}.` };
    return { ok: true, message: res.booked ? `Gebucht. Bestand jetzt: ${now}.` : `${type === "COUNT" ? "Der Bestand stimmt schon" : "Das war schon gebucht"}: ${now}.` };
  } catch (e) {
    return actionError(e, "bookStockAction", "Buchen fehlgeschlagen.");
  }
}

/** Schaltet "Lagerbestand führen" am Artikel ein. */
export async function startTrackingAction(productId: string): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    await updateProduct(org.id, z.string().parse(productId), { trackStock: true }, await requireSessionActor());
    refresh();
    return { ok: true };
  } catch (e) {
    return actionError(e, "startTrackingAction", "Einschalten fehlgeschlagen.");
  }
}

/** Code vom Handscanner oder getippter Text; ohne genauen Treffer leer (die Seite sucht dann nach dem Namen). */
export async function scanAction(input: string): Promise<{ hits: ScanHit[]; error?: string }> {
  try {
    const org = await requireActionOrg();
    return { hits: await resolveScan(org.id, z.string().max(2000).parse(input)) };
  } catch (e) {
    return { hits: [], error: actionError(e, "scanAction", "Suche fehlgeschlagen.").error };
  }
}

const text = (fd: FormData, key: string): string => {
  const v = fd.get(key);
  return typeof v === "string" ? v.trim() : "";
};

export async function saveLocationAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    const id = text(fd, "id");
    const row = await saveLocation(org.id, id || null, { name: text(fd, "name"), code: text(fd, "code"), note: text(fd, "note") });
    refresh();
    return { ok: true, message: id ? "Gespeichert." : `Angelegt: ${row.name} (${row.code}).` };
  } catch (e) {
    return actionError(e, "saveLocationAction", "Speichern fehlgeschlagen.");
  }
}

export async function createLocationSeriesAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    const int = (key: string) => (/^\d{1,4}$/.test(text(fd, key)) ? Number(text(fd, key)) : null);
    const from = int("from");
    const to = int("to");
    if (from === null || to === null) return { ok: false, error: "Bitte Start- und Endnummer eingeben, zum Beispiel 1 und 12." };
    const res = await createLocationSeries(org.id, { name: text(fd, "name"), codePrefix: text(fd, "codePrefix"), from, to });
    refresh();
    return { ok: true, message: `${res.count} Lagerorte angelegt: ${res.first} bis ${res.last}.` };
  } catch (e) {
    return actionError(e, "createLocationSeriesAction", "Anlegen fehlgeschlagen.");
  }
}

export async function archiveLocationAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    const archived = text(fd, "archived") === "1";
    await setLocationArchived(org.id, text(fd, "id"), archived);
    refresh();
    return { ok: true, message: archived ? "Archiviert." : "Wieder aktiv." };
  } catch (e) {
    return actionError(e, "archiveLocationAction", "Archivieren fehlgeschlagen.");
  }
}
