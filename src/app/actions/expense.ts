"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { toCents } from "@/lib/editor/parse";
import { createExpense, dismissSuggestion, finishReminder, setExpenseStatus, setOccurrenceSkipped, updateExpense } from "@/domain/expense/manage";
import type { ActionResult } from "./result";
import { actionError } from "./action-error";

const id = z.string().min(1).max(64);
const text = (fd: FormData, key: string): string => String(fd.get(key) ?? "").trim();
const refresh = () => revalidatePath("/", "layout");

function inputOf(fd: FormData) {
  return {
    name: text(fd, "name"),
    interval: text(fd, "interval"),
    amountCents: toCents(text(fd, "amount")) ?? undefined,
    nextDue: text(fd, "nextDue"),
    receiptExpected: fd.get("receiptExpected") !== null,
    cancelNote: text(fd, "cancelNote"),
    remindOn: text(fd, "remindOn") || null,
    // Ohne Kostenstellen gibt es das Feld nicht: dann bleibt alles, wie es ist.
    ...(fd.has("costCenterId") ? { costCenterId: text(fd, "costCenterId") || null } : {}),
  };
}

/** Legt eine regelmaessige Ausgabe an (`source` = Beleg oder Zahlung, aus der sie stammt) oder aendert sie. */
export async function saveExpenseAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  let target: string;
  try {
    const org = await requireActionOrg();
    const actor = await requireSessionActor();
    const existing = text(fd, "id");
    if (existing !== "") {
      await updateExpense(org.id, id.parse(existing), inputOf(fd), actor);
      refresh();
      return { ok: true, message: "Gespeichert." };
    }
    const kind = text(fd, "sourceKind");
    target = await createExpense(org.id, inputOf(fd), kind === "" ? null : { kind, id: text(fd, "sourceId") }, actor);
    refresh();
  } catch (e) {
    return actionError(e, "saveExpenseAction", "Speichern fehlgeschlagen.");
  }
  redirect(`/buchhaltung/regelmaessig/${target}`);
}

async function run(what: string, fn: (orgId: string, actor: string) => Promise<void>): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    await fn(org.id, await requireSessionActor());
    refresh();
    return { ok: true };
  } catch (e) {
    return actionError(e, what, "Speichern fehlgeschlagen.");
  }
}

export async function setExpenseStatusAction(expenseId: string, status: "ACTIVE" | "PAUSED" | "ENDED"): Promise<ActionResult> {
  return run("setExpenseStatusAction", (orgId, actor) => setExpenseStatus(orgId, id.parse(expenseId), z.enum(["ACTIVE", "PAUSED", "ENDED"]).parse(status), actor));
}

/** "Fällt aus" bzw. wieder erwarten. */
export async function skipOccurrenceAction(expenseId: string, due: string, skipped: boolean): Promise<ActionResult> {
  return run("skipOccurrenceAction", (orgId, actor) => setOccurrenceSkipped(orgId, id.parse(expenseId), due, z.boolean().parse(skipped), actor));
}

export async function finishReminderAction(expenseId: string): Promise<ActionResult> {
  return run("finishReminderAction", (orgId, actor) => finishReminder(orgId, id.parse(expenseId), actor));
}

/** Vorschlag nicht mehr zeigen. */
export async function dismissExpenseAction(source: { kind: string; id: string }): Promise<ActionResult> {
  return run("dismissExpenseAction", (orgId, actor) => dismissSuggestion(orgId, source, actor));
}
