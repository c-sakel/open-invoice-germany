"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { deleteCustomerNote, saveCustomerNote } from "@/domain/customer/notes";
import type { CustomerNoteInput } from "@/schemas/customer-note";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const id = z.string().min(1).max(64);

export async function saveCustomerNoteAction(customerId: string, input: CustomerNoteInput, noteId?: string): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    await saveCustomerNote(org.id, id.parse(customerId), input, await requireSessionActor(), noteId === undefined ? undefined : id.parse(noteId));
    revalidatePath(`/kunden/${customerId}`);
    return { ok: true };
  } catch (e) {
    return actionError(e, "saveCustomerNoteAction", "Speichern fehlgeschlagen.");
  }
}

export async function deleteCustomerNoteAction(customerId: string, noteId: string): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    await deleteCustomerNote(org.id, id.parse(customerId), id.parse(noteId), await requireSessionActor());
    revalidatePath(`/kunden/${customerId}`);
    return { ok: true };
  } catch (e) {
    return actionError(e, "deleteCustomerNoteAction", "Löschen fehlgeschlagen.");
  }
}
