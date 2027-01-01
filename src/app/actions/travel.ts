"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { formatCents } from "@/lib/money";
import { accountingErrorMessage } from "@/components/accounting/accounting-ui";
import { AccountingError } from "@/domain/accounting/errors";
import { bookTravelEntries, releaseTravelReceipt } from "@/domain/travel/book";
import { deleteTravelEntry, saveTravelEntry } from "@/domain/travel/entries";
import type { TravelEntryInput } from "@/schemas/travel";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const PATH = "/buchhaltung/fahrten";
const id = z.string().min(1).max(64);

export async function saveTravelAction(input: TravelEntryInput, entryId?: string): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    const res = await saveTravelEntry(org.id, input, await requireSessionActor(), entryId === undefined ? undefined : id.parse(entryId));
    revalidatePath(PATH);
    const split = res.ids.length > 1 ? " Die Reise geht über den Jahreswechsel und steht in beiden Jahren mit ihrem Teil." : "";
    return { ok: true, message: `Gespeichert: ${formatCents(res.amountCents)}.${split}` };
  } catch (e) {
    return actionError(e, "saveTravelAction", "Speichern fehlgeschlagen.");
  }
}

export async function deleteTravelAction(entryId: string): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    await deleteTravelEntry(org.id, id.parse(entryId), await requireSessionActor());
    revalidatePath(PATH);
    return { ok: true, message: "Gelöscht." };
  } catch (e) {
    return actionError(e, "deleteTravelAction", "Löschen fehlgeschlagen.");
  }
}

export interface TravelBookResponse extends ActionResult {
  receiptId?: string;
  /** Der Monat ist abgeschlossen: die Oberflaeche fragt nach einem Buchungstag. */
  periodClosed?: boolean;
}

export async function bookTravelAction(ids: string[], bookingDate?: string): Promise<TravelBookResponse> {
  try {
    const org = await requireActionOrg();
    const res = await bookTravelEntries(org.id, { ids, ...(bookingDate ? { bookingDate } : {}) }, await requireSessionActor());
    revalidatePath("/", "layout");
    return { ok: true, receiptId: res.receiptId, message: `${formatCents(res.totalCents)} gebucht.` };
  } catch (e) {
    if (e instanceof AccountingError) {
      if (e.code === "PERIOD_CLOSED") return { ok: false, periodClosed: true, error: "Dieser Monat ist schon abgeschlossen. Bitte einen späteren Buchungstag wählen." };
      return { ok: false, error: accountingErrorMessage(e.code, e.details) };
    }
    return actionError(e, "bookTravelAction", "Buchen fehlgeschlagen. Es wurde nichts gebucht.");
  }
}

export async function releaseTravelAction(receiptId: string): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    await releaseTravelReceipt(org.id, id.parse(receiptId), await requireSessionActor());
    revalidatePath("/", "layout");
    return { ok: true, message: "Die Einträge sind wieder frei." };
  } catch (e) {
    return actionError(e, "releaseTravelAction", "Freigeben fehlgeschlagen.");
  }
}
