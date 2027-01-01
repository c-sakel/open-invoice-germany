"use server";

import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { explainNumberGap } from "@/domain/audit/controls/number-gaps";
import { acknowledgeControlReport, createControlReport } from "@/domain/audit/controls/report";
import { runControls } from "@/domain/audit/controls/run";
import { recordRestoreTest } from "@/domain/audit/restore-test";
import { setRetentionHold } from "@/domain/audit/retention";
import { setAutoClose } from "@/domain/accounting/auto-close";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const BASE = "/einstellungen/pruefung";

async function save(name: string, paths: readonly string[], message: string, write: (orgId: string, actor: string) => Promise<unknown>): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    await write(org.id, await requireSessionActor("owner"));
    for (const p of [BASE, ...paths]) revalidatePath(p);
    return { ok: true, message };
  } catch (e) {
    return actionError(e, name, "Speichern fehlgeschlagen.");
  }
}

/** Luecke im Nummernkreis erklaeren. */
export async function explainNumberGapAction(input: unknown): Promise<ActionResult> {
  return save("explainNumberGapAction", [`${BASE}/nummern`], "Erklärung gespeichert.", (orgId, actor) => explainNumberGap(orgId, input, actor));
}

/** Probe der Ruecksicherung von Hand eintragen. */
export async function recordRestoreTestAction(input: unknown): Promise<ActionResult> {
  return save("recordRestoreTestAction", [], "Probe eingetragen.", (orgId, actor) => recordRestoreTest(orgId, input, actor));
}

/** Kontrollbericht als gesehen bestaetigen. */
export async function acknowledgeReportAction(input: unknown): Promise<ActionResult> {
  return save("acknowledgeReportAction", [`${BASE}/berichte`], "Als gesehen bestätigt.", (orgId, actor) => acknowledgeControlReport(orgId, input, actor));
}

/** Stand jetzt als Kontrollbericht festhalten. */
export async function createReportAction(): Promise<ActionResult> {
  return save("createReportAction", [`${BASE}/berichte`], "Stand festgehalten.", async (orgId, actor) => {
    const now = new Date();
    return createControlReport(orgId, await runControls(orgId, { now }), { kind: "MANUAL", periodKey: now.toISOString(), actor, now });
  });
}

/** Aufbewahrungsfrist eines Jahres weiterlaufen lassen oder wieder freigeben. */
export async function setRetentionHoldAction(input: unknown): Promise<ActionResult> {
  return save("setRetentionHoldAction", [`${BASE}/aufbewahrung`], "Gespeichert.", (orgId, actor) => setRetentionHold(orgId, input, actor));
}

/** Vergangene Monate von selbst abschliessen: ein oder aus. */
export async function setAutoCloseAction(input: unknown): Promise<ActionResult> {
  return save("setAutoCloseAction", ["/einstellungen/buchhaltung", "/buchhaltung/perioden"], "Gespeichert.", (orgId, actor) => setAutoClose(orgId, input, actor));
}
