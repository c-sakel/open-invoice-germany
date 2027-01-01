"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { billOpenTimes, discardTimeDraft, releaseCancelledTimes } from "@/domain/time/bill";
import { durationLabel } from "@/domain/time/calc";
import { deleteTimeEntry, discardTimer, saveTimeEntry, startTimer, stopTimer } from "@/domain/time/entries";
import { saveWeekCell } from "@/domain/time/week";
import type { TimeBillInput, TimeEntryInput, TimerStartInput, WeekCellInput } from "@/schemas/time";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const id = z.string().min(1).max(64);

/** Gemeinsamer Rahmen: Firma und Anmeldung pruefen, ausfuehren, Seite neu laden, Fehler im Klartext. */
async function act<R extends ActionResult>(what: string, fallback: string, work: (orgId: string, actor: string) => Promise<R>): Promise<R | ActionResult> {
  try {
    const org = await requireActionOrg();
    const res = await work(org.id, await requireSessionActor());
    // Die laufende Uhr steht in der Kopfleiste jeder Seite, die Zeiten auch am Projekt und beim Kunden.
    revalidatePath("/", "layout");
    return res;
  } catch (e) {
    return actionError(e, what, fallback);
  }
}

export async function startTimerAction(input: TimerStartInput): Promise<ActionResult> {
  return act("startTimerAction", "Starten fehlgeschlagen.", async (orgId, actor) => {
    await startTimer(orgId, input, actor);
    return { ok: true };
  });
}

export async function stopTimerAction(): Promise<ActionResult> {
  return act("stopTimerAction", "Stoppen fehlgeschlagen.", async (orgId, actor) => {
    const res = await stopTimer(orgId, actor);
    return { ok: true, message: `${durationLabel(res.minutes)} eingetragen.` };
  });
}

export async function discardTimerAction(): Promise<ActionResult> {
  return act("discardTimerAction", "Verwerfen fehlgeschlagen.", async (orgId, actor) => {
    await discardTimer(orgId, actor);
    return { ok: true, message: "Die Uhr wurde verworfen." };
  });
}

export async function saveTimeAction(input: TimeEntryInput, entryId?: string): Promise<ActionResult> {
  return act("saveTimeAction", "Speichern fehlgeschlagen.", async (orgId, actor) => {
    await saveTimeEntry(orgId, input, actor, entryId === undefined ? undefined : id.parse(entryId));
    return { ok: true, message: "Gespeichert." };
  });
}

export async function deleteTimeAction(entryId: string): Promise<ActionResult> {
  return act("deleteTimeAction", "Löschen fehlgeschlagen.", async (orgId) => {
    await deleteTimeEntry(orgId, id.parse(entryId), await requireSessionActor());
    return { ok: true, message: "Gelöscht." };
  });
}

/** Eine Zelle der Wochentabelle; `entryId` = Eintrag danach, null = leer. */
export async function saveWeekCellAction(input: WeekCellInput): Promise<ActionResult & { entryId?: string | null }> {
  return act("saveWeekCellAction", "Speichern fehlgeschlagen.", async (orgId, actor): Promise<ActionResult & { entryId?: string | null }> => ({ ok: true, entryId: await saveWeekCell(orgId, input, actor) }));
}

export interface TimeBillResponse extends ActionResult {
  invoiceId?: string;
}
export async function billTimesAction(input: TimeBillInput): Promise<TimeBillResponse> {
  return act("billTimesAction", "Die Rechnung konnte nicht angelegt werden.", async (orgId, actor): Promise<TimeBillResponse> => {
    const res = await billOpenTimes(orgId, input, actor);
    return { ok: true, invoiceId: res.invoiceId };
  });
}

export async function discardTimeDraftAction(invoiceId: string): Promise<ActionResult> {
  return act("discardTimeDraftAction", "Verwerfen fehlgeschlagen.", async (orgId, actor) => {
    await discardTimeDraft(orgId, id.parse(invoiceId), actor);
    return { ok: true, message: "Entwurf verworfen. Die Zeiten sind wieder offen." };
  });
}

export async function releaseTimesAction(invoiceId: string): Promise<ActionResult> {
  return act("releaseTimesAction", "Freigeben fehlgeschlagen.", async (orgId) => {
    await releaseCancelledTimes(orgId, id.parse(invoiceId), await requireSessionActor());
    return { ok: true, message: "Die Zeiten sind wieder offen." };
  });
}
