"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireEditScope, requireSessionActor } from "@/lib/auth/require-session";
import { setIncomeCostCenter, setInvoiceCostCenter } from "@/domain/cost-center/assign";
import { deleteCostCenter, saveCostCenter, setCostCenterArchived } from "@/domain/cost-center/manage";
import { updateIncomingInvoice } from "@/domain/incoming/update";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const idSchema = z.string().min(1).max(64);
const KINDS = ["INVOICE", "RECEIPT", "INCOME"] as const;
export type CostCenterDocKind = (typeof KINDS)[number];

async function run(what: string, message: string, fn: (orgId: string, actor: string) => Promise<unknown>): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    await fn(org.id, await requireSessionActor());
  } catch (e) {
    return actionError(e, what, "Speichern fehlgeschlagen.");
  }
  revalidatePath("/", "layout");
  return { ok: true, message };
}

export async function saveCostCenterAction(id: string | null, input: { number: string; name: string }): Promise<ActionResult> {
  return run("saveCostCenterAction", "Gespeichert.", (orgId, actor) => saveCostCenter(orgId, idSchema.nullable().parse(id), input, actor));
}

export async function archiveCostCenterAction(id: string, archived: boolean): Promise<ActionResult> {
  return run("archiveCostCenterAction", archived ? "Archiviert." : "Wieder aktiv.", (orgId, actor) => setCostCenterArchived(orgId, idSchema.parse(id), z.boolean().parse(archived), actor));
}

export async function deleteCostCenterAction(id: string): Promise<ActionResult> {
  return run("deleteCostCenterAction", "Gelöscht.", (orgId, actor) => deleteCostCenter(orgId, idSchema.parse(id), actor));
}

/** Kostenstelle an Rechnung, Eingangsbeleg oder Einnahme setzen; `null` nimmt sie weg. */
export async function assignCostCenterAction(kind: CostCenterDocKind, docId: string, costCenterId: string | null): Promise<ActionResult> {
  return run("assignCostCenterAction", "Gespeichert.", async (orgId, actor) => {
    const id = idSchema.parse(docId);
    const what = z.enum(KINDS).parse(kind);
    await requireEditScope(what === "RECEIPT" ? "BELEGE" : "RECHNUNGEN");
    switch (what) {
      case "INVOICE":
        return setInvoiceCostCenter(orgId, id, costCenterId, actor);
      case "INCOME":
        return setIncomeCostCenter(orgId, id, costCenterId, actor);
      case "RECEIPT":
        return updateIncomingInvoice(orgId, id, { costCenterId }, actor);
    }
  });
}
