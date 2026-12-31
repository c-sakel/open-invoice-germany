"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { prepareOrder, revertOrder } from "@/domain/transfer/orders";
import type { PrepareTransferInput } from "@/schemas/transfer";
import type { ActionResult } from "./result";
import { actionError } from "./action-error";

const id = z.string().min(1).max(64);

/** Legt die Ueberweisungsdatei an. Es wird nichts an eine Bank geschickt und nichts gebucht. */
export async function prepareTransferAction(input: PrepareTransferInput): Promise<ActionResult & { id?: string }> {
  try {
    const org = await requireActionOrg();
    const res = await prepareOrder(org.id, input, await requireSessionActor());
    revalidatePath("/", "layout");
    return { ok: true, id: res.id };
  } catch (e) {
    return actionError(e, "prepareTransferAction", "Die Datei konnte nicht erstellt werden.");
  }
}

/** Nimmt die ganze Datei (`itemId` null) oder eine Ueberweisung daraus zurueck. */
export async function revertTransferAction(orderId: string, itemId: string | null): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    await revertOrder(org.id, id.parse(orderId), id.nullable().parse(itemId), await requireSessionActor());
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return actionError(e, "revertTransferAction", "Zurücknehmen fehlgeschlagen.");
  }
}
