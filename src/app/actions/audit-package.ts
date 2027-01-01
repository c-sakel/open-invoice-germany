"use server";

import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { removeAuditPackageFile, startAuditPackage } from "@/domain/audit/packages";
import { userIdSchema } from "@/schemas/user";
import { auditExportQuerySchema, type AuditExportQuery } from "@/schemas/audit";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const PATH = "/einstellungen/pruefung/export";

/** Paket im Hintergrund erstellen; die Seite fragt den Stand ab (GET /api/settings/audit/packages). */
export async function startAuditPackageAction(input: AuditExportQuery): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    const actor = await requireSessionActor("owner");
    await startAuditPackage(org.id, auditExportQuerySchema.parse(input), actor);
    revalidatePath(PATH);
    return { ok: true };
  } catch (e) {
    return actionError(e, "startAuditPackageAction", "Das Paket ließ sich nicht starten.");
  }
}

export async function removeAuditPackageAction(id: string): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    await removeAuditPackageFile(org.id, userIdSchema.parse(id));
    revalidatePath(PATH);
    return { ok: true, message: "Datei entfernt. Der Eintrag bleibt als Nachweis stehen." };
  } catch (e) {
    return actionError(e, "removeAuditPackageAction", "Entfernen fehlgeschlagen.");
  }
}
