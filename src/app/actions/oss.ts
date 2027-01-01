"use server";

import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { ossMarkSchema, ossQuarterSchema, type OssDecisionInput, type OssQuarterInput, type OssSettingsInput } from "@/schemas/oss";
import { decideOssInvoices, saveOssSettings } from "@/domain/oss/settings";
import { markOssReturn, reopenOssReturn } from "@/domain/oss/returns";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const FAILED = "Speichern fehlgeschlagen.";

/** Beginn im One-Stop-Shop und Voreinstellung speichern; wartende Buchungen laufen danach wieder an. */
export async function saveOssSettingsAction(input: OssSettingsInput): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    const r = await saveOssSettings(org.id, input, await requireSessionActor("owner"));
    revalidatePath("/", "layout");
    const gaps = r.missingAccounts.map((a) => `${a.number ?? ""} ${a.name}`.trim());
    if (gaps.length > 0) return { ok: true, message: `Gespeichert. Diese Kontonummern gibt es bei dir schon mit anderer Bedeutung: ${gaps.join(", ")}. Lege die Konten unter „Buchungen klären“ mit einer freien Nummer an.` };
    return { ok: true, message: r.released > 0 ? "Gespeichert. Wartende Rechnungen werden jetzt nach und nach gebucht." : "Gespeichert." };
  } catch (e) {
    return actionError(e, "saveOssSettingsAction", FAILED);
  }
}

/** Antwort, ob deutsche Steuer oder der ermäßigte Satz des Kundenlands gemeint ist. */
export async function decideOssInvoicesAction(input: OssDecisionInput): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    await decideOssInvoices(org.id, input, await requireSessionActor("owner"));
    revalidatePath("/", "layout");
    return { ok: true, message: "Gespeichert." };
  } catch (e) {
    return actionError(e, "decideOssInvoicesAction", FAILED);
  }
}

export async function markOssReturnAction(input: OssQuarterInput & { valuesSha256: string }): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    const v = ossMarkSchema.parse(input);
    await markOssReturn(org.id, { year: v.year, quarter: v.quarter }, v.valuesSha256, await requireSessionActor());
    revalidatePath("/", "layout");
    return { ok: true, message: "Als abgegeben markiert." };
  } catch (e) {
    return actionError(e, "markOssReturnAction", FAILED);
  }
}

/** Nimmt die festgehaltenen Zahlen einer abgegebenen Meldung zurück, wie ein Monat, der wieder geöffnet wird: nur der Inhaber. */
export async function reopenOssReturnAction(input: OssQuarterInput): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    const v = ossQuarterSchema.parse(input);
    await reopenOssReturn(org.id, { year: v.year, quarter: v.quarter }, await requireSessionActor("owner"));
    revalidatePath("/", "layout");
    return { ok: true, message: "Die Meldung ist wieder offen." };
  } catch (e) {
    return actionError(e, "reopenOssReturnAction", FAILED);
  }
}
