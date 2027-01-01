"use server";

/**
 * Server-Action der Kundenportal-Einstellungen: gleiche Validierung und dieselbe Domainfunktion wie REST und MCP.
 */
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { describeError } from "@/lib/safe-error";
import { loadPortalSettings, savePortalSettings, type PortalSettingsView } from "@/domain/portal/settings";
import { firstError } from "@/lib/forms/issue-text";

export type SavePortalSettingsResult = { ok: true; settings: PortalSettingsView } | { ok: false; error: string };

export async function savePortalSettingsAction(input: unknown): Promise<SavePortalSettingsResult> {
  try {
    const org = await requireActionOrg("owner");
    const actor = await requireSessionActor("owner");
    await savePortalSettings(org.id, input, actor);
    revalidatePath("/einstellungen/kundenportal");
    revalidatePath("/kunden/[id]", "page");
    return { ok: true, settings: await loadPortalSettings(org.id) };
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: firstError(e.issues) };
    console.error("savePortalSettings:", describeError(e));
    return { ok: false, error: "Die Einstellungen konnten nicht gespeichert werden." };
  }
}
