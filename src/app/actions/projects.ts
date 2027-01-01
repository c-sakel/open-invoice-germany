"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { PROJECT_DOC_SCOPE } from "@/lib/auth/entity-areas";
import { requireActionOrg, requireEditScope, requireSessionActor } from "@/lib/auth/require-session";
import { updateIncomingInvoice } from "@/domain/incoming/update";
import { setInvoiceProject, setQuoteProject, setTravelProject } from "@/domain/project/assign";
import { deleteProject, saveProject } from "@/domain/project/manage";
import { PROJECT_STATUSES, type ProjectFormInput, type ProjectStatus } from "@/schemas/project";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const idSchema = z.string().min(1).max(64);
const KINDS = ["INVOICE", "QUOTE", "RECEIPT", "TRAVEL"] as const;
export type ProjectDocKind = (typeof KINDS)[number];

async function run<R extends ActionResult>(what: string, fn: (orgId: string, actor: string) => Promise<R>): Promise<R | ActionResult> {
  try {
    const org = await requireActionOrg();
    const res = await fn(org.id, await requireSessionActor());
    revalidatePath("/", "layout");
    return res;
  } catch (e) {
    return actionError(e, what, "Speichern fehlgeschlagen.");
  }
}

export interface ProjectSaveResponse extends ActionResult {
  projectId?: string;
}
export async function saveProjectAction(input: ProjectFormInput, projectId?: string): Promise<ProjectSaveResponse> {
  return run("saveProjectAction", async (orgId, actor): Promise<ProjectSaveResponse> => {
    const row = await saveProject(orgId, input, actor, projectId === undefined ? undefined : idSchema.parse(projectId));
    return { ok: true, message: "Gespeichert.", projectId: row.id };
  });
}

const STATUS_TEXT: Record<ProjectStatus, string> = { ACTIVE: "Das Projekt ist aktiv.", PAUSED: "Das Projekt ist pausiert.", DONE: "Das Projekt ist abgeschlossen." };
export async function setProjectStatusAction(projectId: string, status: ProjectStatus): Promise<ActionResult> {
  return run("setProjectStatusAction", async (orgId, actor) => {
    const next = z.enum(PROJECT_STATUSES).parse(status);
    await saveProject(orgId, { status: next }, actor, idSchema.parse(projectId));
    return { ok: true, message: STATUS_TEXT[next] };
  });
}

export async function deleteProjectAction(projectId: string): Promise<ActionResult> {
  return run("deleteProjectAction", async (orgId, actor) => {
    await deleteProject(orgId, idSchema.parse(projectId), actor);
    return { ok: true, message: "Gelöscht." };
  });
}

/** Projekt an Rechnung, Dokument, Eingangsbeleg oder Fahrt setzen; `null` nimmt es weg. */
export async function assignProjectAction(kind: ProjectDocKind, docId: string, projectId: string | null): Promise<ActionResult> {
  return run("assignProjectAction", async (orgId, actor) => {
    const id = idSchema.parse(docId);
    const of = z.enum(KINDS).parse(kind);
    await requireEditScope(...PROJECT_DOC_SCOPE[of]);
    switch (of) {
      case "INVOICE":
        await setInvoiceProject(orgId, id, projectId, actor);
        break;
      case "QUOTE":
        await setQuoteProject(orgId, id, projectId, actor);
        break;
      case "RECEIPT":
        await updateIncomingInvoice(orgId, id, { projectId }, actor);
        break;
      case "TRAVEL":
        await setTravelProject(orgId, id, projectId, actor);
        break;
    }
    return { ok: true, message: projectId === null ? "Das Projekt ist nicht mehr eingetragen." : "Dem Projekt zugeordnet." };
  });
}
