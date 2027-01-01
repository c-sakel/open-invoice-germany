"use server";

/** Server-Aktionen des zweiten Archivs (S3). Zugangsdaten gehen nur hinein, nie zurueck in die Oberflaeche. */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { RateLimitError, rateLimit } from "@/lib/rate-limit";
import { S3_ERROR_TEXT, S3Error } from "@/lib/s3/types";
import { restoreMissing } from "@/domain/external-archive/restore";
import { runArchiveNow, type ArchiveRunResult } from "@/domain/external-archive/run";
import { removeArchive, retestArchive, retryCopies, saveArchive, setArchivePaused } from "@/domain/external-archive/store";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const files = (n: number): string => (n === 1 ? "1 Datei" : `${n.toLocaleString("de-DE")} Dateien`);

function runAnswer(r: ArchiveRunResult): ActionResult {
  if (r.error !== null) return { ok: false, error: S3_ERROR_TEXT[r.error as keyof typeof S3_ERROR_TEXT] ?? S3_ERROR_TEXT.ANSWER_INVALID };
  const done = r.stored === 0 ? "Es gab nichts Neues zu kopieren." : `${files(r.stored)} kopiert.`;
  return { ok: true, message: r.open > 0 ? `${done} ${files(r.open)} folgen von selbst im Hintergrund.` : done };
}

async function act(what: string, fn: (orgId: string, actor: string) => Promise<ActionResult>): Promise<ActionResult> {
  const org = await requireActionOrg("owner");
  const actor = await requireSessionActor("owner");
  try {
    rateLimit(`external-archive:${org.id}`, { limit: 30, windowMs: 10 * 60_000 });
    const r = await fn(org.id, actor);
    revalidatePath("/einstellungen/pruefung", "layout");
    return r;
  } catch (e) {
    if (e instanceof S3Error) return { ok: false, error: S3_ERROR_TEXT[e.code] };
    if (e instanceof RateLimitError) return { ok: false, error: "Zu viele Versuche. Warte kurz und versuche es noch einmal." };
    return actionError(e, what, "Das hat nicht geklappt. Bitte noch einmal versuchen.");
  }
}

/** Speichern heisst testen: erst wenn Ablegen, Zuruecklesen und der Loeschschutz klappen, wird etwas gespeichert. */
export async function saveExternalArchiveAction(input: unknown): Promise<ActionResult> {
  return act("saveExternalArchiveAction", async (orgId, actor) => {
    await saveArchive(orgId, input, actor);
    return { ok: true, message: "Verbunden und geprüft. Deine Belege werden jetzt nach und nach kopiert." };
  });
}

export async function testExternalArchiveAction(): Promise<ActionResult> {
  return act("testExternalArchiveAction", async (orgId) => {
    await retestArchive(orgId);
    return { ok: true, message: "Alles in Ordnung: Ablegen, Zurücklesen und Löschschutz funktionieren." };
  });
}

export async function runExternalArchiveAction(): Promise<ActionResult> {
  return act("runExternalArchiveAction", async (orgId) => {
    const r = await runArchiveNow(orgId);
    return r.locked ? { ok: false, error: "Es wird gerade schon kopiert. Lade die Seite gleich neu." } : runAnswer(r.result);
  });
}

export async function retryExternalArchiveAction(): Promise<ActionResult> {
  return act("retryExternalArchiveAction", async (orgId, actor) => {
    await retryCopies(orgId, actor);
    const r = await runArchiveNow(orgId);
    return r.locked ? { ok: true, message: "Vorgemerkt. Die Dateien werden gleich noch einmal kopiert." } : runAnswer(r.result);
  });
}

export async function restoreExternalArchiveAction(): Promise<ActionResult> {
  return act("restoreExternalArchiveAction", async (orgId, actor) => {
    const r = await restoreMissing(orgId, actor);
    if (r.missing === 0) return { ok: true, message: "Auf dem Server fehlt keine Datei." };
    const text = `${files(r.restored)} zurückgeholt.${r.more ? " Es fehlen noch weitere, bitte noch einmal drücken." : ""}`;
    return r.lost > 0 ? { ok: false, error: `${text} ${files(r.lost)} ließen sich auch im zweiten Archiv nicht unverändert finden.` } : { ok: true, message: text };
  });
}

export async function pauseExternalArchiveAction(paused: boolean): Promise<ActionResult> {
  return act("pauseExternalArchiveAction", async (orgId, actor) => {
    await setArchivePaused(orgId, z.boolean().parse(paused), actor);
    return { ok: true, message: paused ? "Angehalten. Neue Belege werden nicht mehr kopiert." : "Das Kopieren läuft wieder." };
  });
}

export async function removeExternalArchiveAction(): Promise<ActionResult> {
  return act("removeExternalArchiveAction", async (orgId, actor) => {
    await removeArchive(orgId, actor);
    return { ok: true };
  });
}
