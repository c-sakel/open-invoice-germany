"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { completeTask, deleteTask, reopenTask, saveTask } from "@/domain/task/tasks";
import { formatIsoDayDe } from "@/lib/iso-day";
import type { TaskFormInput } from "@/schemas/task";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const id = z.string().min(1).max(64);

/** Gemeinsamer Rahmen: Firma und Anmeldung pruefen, ausfuehren, Seite neu laden, Fehler im Klartext. */
async function act(what: string, fallback: string, work: (orgId: string, actor: string) => Promise<string | undefined>): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    const message = await work(org.id, await requireSessionActor());
    revalidatePath("/", "layout");
    return { ok: true, message };
  } catch (e) {
    return actionError(e, what, fallback);
  }
}

export async function saveTaskAction(input: TaskFormInput, taskId?: string): Promise<ActionResult> {
  return act("saveTaskAction", "Speichern fehlgeschlagen.", async (orgId, actor) => {
    await saveTask(orgId, input, actor, taskId === undefined ? undefined : id.parse(taskId));
    return undefined;
  });
}

export async function completeTaskAction(taskId: string): Promise<ActionResult> {
  return act("completeTaskAction", "Das Abhaken hat nicht geklappt.", async (orgId, actor) => {
    const { nextDueOn } = await completeTask(orgId, id.parse(taskId), actor);
    return nextDueOn === null ? "Erledigt." : `Erledigt. Die nächste ist am ${formatIsoDayDe(nextDueOn)} fällig.`;
  });
}

export async function reopenTaskAction(taskId: string): Promise<ActionResult> {
  return act("reopenTaskAction", "Das hat nicht geklappt.", async (orgId) => {
    await reopenTask(orgId, id.parse(taskId));
    return "Die Aufgabe ist wieder offen.";
  });
}

export async function deleteTaskAction(taskId: string): Promise<ActionResult> {
  return act("deleteTaskAction", "Löschen fehlgeschlagen.", async (orgId) => {
    await deleteTask(orgId, id.parse(taskId));
    return "Gelöscht.";
  });
}
