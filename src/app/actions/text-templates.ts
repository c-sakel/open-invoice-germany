"use server";

import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import {
  saveTextTemplate,
  deleteTextTemplate,
  setDefaultTextTemplate,
  TemplateNotFoundError,
  SystemTemplateProtectedError,
  TemplateNameConflictError,
} from "@/domain/text-template/manage";
import type { ActionResult } from "./result";
import { actionError } from "./action-error";

function str(fd: FormData, key: string): string | undefined {
  const v = fd.get(key);
  const s = typeof v === "string" ? v.trim() : "";
  return s === "" ? undefined : s;
}

/** Legt eine Dokumenttextvorlage an oder aktualisiert sie. */
export async function saveTextTemplateAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  const input = {
    id: str(fd, "id"),
    name: str(fd, "name"),
    docType: str(fd, "docType"),
    position: str(fd, "position"),
    language: str(fd, "language"),
    body: str(fd, "body"),
    isDefault: fd.get("isDefault") === "on",
  };

  try {
    const org = await requireActionOrg();
    await saveTextTemplate(org.id, input, await requireSessionActor());
  } catch (e) {
    if (e instanceof TemplateNameConflictError) return { ok: false, error: e.message };
    if (e instanceof TemplateNotFoundError) return { ok: false, error: "Vorlage nicht gefunden." };
    return actionError(e, "saveTextTemplateAction", "Speichern fehlgeschlagen.");
  }
  revalidatePath("/einstellungen/textvorlagen");
  return { ok: true };
}

/** Loescht eine Dokumenttextvorlage. */
export async function deleteTextTemplateAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  const id = str(fd, "id");
  if (!id) return { ok: false, error: "Vorlage nicht gefunden." };

  try {
    const org = await requireActionOrg();
    await deleteTextTemplate(org.id, id, await requireSessionActor());
  } catch (e) {
    if (e instanceof TemplateNotFoundError) return { ok: false, error: "Vorlage nicht gefunden." };
    if (e instanceof SystemTemplateProtectedError) return { ok: false, error: e.message };
    return actionError(e, "deleteTextTemplateAction", "Löschen fehlgeschlagen.");
  }
  revalidatePath("/einstellungen/textvorlagen");
  return { ok: true };
}

/** Setzt eine Dokumenttextvorlage als Standard fuer ihre (docType, position)-Kombination. */
export async function setDefaultTextTemplateAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  const id = str(fd, "id");
  if (!id) return { ok: false, error: "Vorlage nicht gefunden." };

  try {
    const org = await requireActionOrg();
    await setDefaultTextTemplate(org.id, id, await requireSessionActor());
  } catch (e) {
    if (e instanceof TemplateNotFoundError) return { ok: false, error: "Vorlage nicht gefunden." };
    return actionError(e, "setDefaultTextTemplateAction", "Aktion fehlgeschlagen.");
  }
  revalidatePath("/einstellungen/textvorlagen");
  return { ok: true };
}
