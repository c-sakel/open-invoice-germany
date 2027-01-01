"use server";

import { revalidatePath } from "next/cache";
import { approveProcedureDoc, saveAnswers } from "@/domain/procedure-doc/store";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import type { Answer } from "@/lib/procedure-doc/questions";
import type { ApproveProcedureDocInput } from "@/schemas/procedure-doc";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const PAGE = "/einstellungen/pruefung/verfahrensdokumentation";

/** Antworten eines Schritts zwischenspeichern; nicht genannte Fragen bleiben, wie sie sind. */
export async function saveProcedureAnswersAction(answers: Record<string, Answer>): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    await saveAnswers(org.id, answers, await requireSessionActor("owner"));
    revalidatePath(PAGE);
    return { ok: true };
  } catch (e) {
    return actionError(e, "saveProcedureAnswersAction", "Speichern fehlgeschlagen.");
  }
}

/** Fassung freigeben: PDF ablegen und protokollieren. Danach unveraenderlich. */
export async function approveProcedureDocAction(input: ApproveProcedureDocInput): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    const { version } = await approveProcedureDoc(org.id, input, await requireSessionActor("owner"));
    revalidatePath(PAGE);
    return { ok: true, message: `Fassung ${version} ist freigegeben und abgelegt.` };
  } catch (e) {
    return actionError(e, "approveProcedureDocAction", "Freigeben fehlgeschlagen. Es wurde nichts abgelegt.");
  }
}
