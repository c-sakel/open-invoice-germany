"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { setYearEndCheck, YEAR_END_KEYS, YEAR_END_MAX, YEAR_END_MIN } from "@/domain/year-end/checklist";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const input = z.object({ year: z.number().int().min(YEAR_END_MIN).max(YEAR_END_MAX), key: z.enum(YEAR_END_KEYS), done: z.boolean() });

/** Punkt der Jahreswechsel-Checkliste von Hand abhaken oder wieder oeffnen. */
export async function setYearEndCheckAction(year: number, key: string, done: boolean): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    const v = input.parse({ year, key, done });
    await setYearEndCheck(org.id, v.year, v.key, v.done, await requireSessionActor());
    revalidatePath("/jahreswechsel");
    return { ok: true };
  } catch (e) {
    return actionError(e, "setYearEndCheckAction", "Speichern fehlgeschlagen.");
  }
}
