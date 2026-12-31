"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { parseDecimalInput } from "@/lib/money";
import { PLAN_GROUPS, PLAN_GROUP_KEYS } from "@/domain/planning/groups";
import { planCents } from "@/domain/planning/input";
import { loadPlan, planFromPriorYear, planYearSchema, savePlan, type PlanLineInput } from "@/domain/planning/plan";
import { ValidationError } from "@/domain/errors";
import type { ActionResult } from "./result";
import { actionError } from "./action-error";

const PAGE = "/buchhaltung/planung";
const formLines = z.array(z.object({ groupKey: z.enum(PLAN_GROUP_KEYS), mode: z.enum(["YEARLY", "MONTHLY"]), year: z.string().max(20), months: z.array(z.string().max(20)).length(12) })).max(PLAN_GROUPS.length);

function amount(input: string, label: string): number {
  const cents = planCents(input);
  if (cents === null) throw new ValidationError(`„${input.trim()}“ bei ${label} ist kein Betrag. Beispiel: 1.200`);
  return cents;
}

/** Plan eines Jahres speichern (ersetzt den vorhandenen). */
export async function savePlanAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  let year: number;
  try {
    const org = await requireActionOrg();
    const actor = await requireSessionActor();
    year = planYearSchema.parse(fd.get("year"));
    let json: unknown;
    try {
      json = JSON.parse(String(fd.get("lines") ?? "[]"));
    } catch {
      throw new ValidationError("Der Plan konnte nicht gelesen werden. Bitte die Seite neu laden.");
    }
    const lines = formLines.parse(json).map((l): PlanLineInput => {
      const label = PLAN_GROUPS.find((g) => g.key === l.groupKey)!.label;
      return l.mode === "YEARLY" ? { groupKey: l.groupKey, mode: "YEARLY", yearCents: amount(l.year, label) } : { groupKey: l.groupKey, mode: "MONTHLY", months: l.months.map((m) => amount(m, label)) };
    });
    await savePlan(org.id, year, lines, actor);
    revalidatePath(PAGE);
  } catch (e) {
    return actionError(e, "savePlanAction", "Speichern fehlgeschlagen.");
  }
  redirect(`${PAGE}?year=${year}`);
}

/** Leer = 0 %; Ergebnis in Zehntelprozent zwischen -100 und 1000 %. */
function percent(raw: FormDataEntryValue | null): number {
  const text = String(raw ?? "").trim().replace(/\s*%$/, "").replace(/^[−–]/, "-");
  if (text === "") return 0;
  const abs = parseDecimalInput(text.replace(/^[+-]\s*/, ""), 1);
  const value = abs === null ? null : text.startsWith("-") ? -abs : abs;
  if (value === null || value < -1000 || value > 10_000) throw new ValidationError("Bitte eine Prozentzahl zwischen -100 und 1000 eingeben, zum Beispiel 5 oder -3,5.");
  return value;
}

/** Plan aus dem Vorjahr anlegen; ein vorhandener Plan wird nur mit Häkchen ersetzt. */
export async function prefillPlanAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  let year: number;
  try {
    const org = await requireActionOrg();
    const actor = await requireSessionActor();
    year = planYearSchema.parse(fd.get("year"));
    if (fd.get("replace") !== "on" && (await loadPlan(org.id, year)).length > 0) throw new ValidationError("Für dieses Jahr gibt es schon einen Plan. Setze das Häkchen, wenn er ersetzt werden soll.");
    const lines = await planFromPriorYear(org.id, year, { INCOME: percent(fd.get("incomePercent")), EXPENSE: percent(fd.get("expensePercent")) });
    await savePlan(org.id, year, lines, actor);
    revalidatePath(PAGE);
  } catch (e) {
    return actionError(e, "prefillPlanAction", "Der Plan konnte nicht angelegt werden.");
  }
  redirect(`${PAGE}?year=${year}&ansicht=bearbeiten`);
}
