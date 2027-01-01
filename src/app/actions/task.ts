"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { TASK_LINK_SCOPE, TASK_PROJECT_SCOPE } from "@/lib/auth/entity-areas";
import { requireActionOrg, requireEditScope, requireSessionActor } from "@/lib/auth/require-session";
import { taskScope } from "@/domain/user-access/visible";
import { completeTask, deleteTask, reopenTask, saveTask } from "@/domain/task/tasks";
import { formatIsoDayDe } from "@/lib/iso-day";
import { TASK_LINK_TYPES, type TaskFormInput } from "@/schemas/task";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const id = z.string().min(1).max(64);

/** Aufgaben zu einer Rechnung, einem Beleg, Kunden oder Projekt gehoeren zu deren Bereich. */
async function requireTaskScope(orgId: string, taskId: string): Promise<void> {
  const scope = await taskScope(orgId, taskId);
  if (scope.length > 0) await requireEditScope(...scope);
}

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
    if (taskId !== undefined) await requireTaskScope(orgId, id.parse(taskId));
    const link = TASK_LINK_TYPES.find((t) => t === input.linkType);
    if (link) await requireEditScope(...TASK_LINK_SCOPE[link]);
    if (input.projectId) await requireEditScope(...TASK_PROJECT_SCOPE);
    await saveTask(orgId, input, actor, taskId === undefined ? undefined : id.parse(taskId));
    return undefined;
  });
}

export async function completeTaskAction(taskId: string): Promise<ActionResult> {
  return act("completeTaskAction", "Das Abhaken hat nicht geklappt.", async (orgId, actor) => {
    await requireTaskScope(orgId, id.parse(taskId));
    const { nextDueOn } = await completeTask(orgId, id.parse(taskId), actor);
    return nextDueOn === null ? "Erledigt." : `Erledigt. Die nächste ist am ${formatIsoDayDe(nextDueOn)} fällig.`;
  });
}

export async function reopenTaskAction(taskId: string): Promise<ActionResult> {
  return act("reopenTaskAction", "Das hat nicht geklappt.", async (orgId) => {
    await requireTaskScope(orgId, id.parse(taskId));
    await reopenTask(orgId, id.parse(taskId));
    return "Die Aufgabe ist wieder offen.";
  });
}

export async function deleteTaskAction(taskId: string): Promise<ActionResult> {
  return act("deleteTaskAction", "Löschen fehlgeschlagen.", async (orgId) => {
    await requireTaskScope(orgId, id.parse(taskId));
    await deleteTask(orgId, id.parse(taskId));
    return "Gelöscht.";
  });
}
