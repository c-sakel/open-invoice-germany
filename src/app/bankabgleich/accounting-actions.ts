"use server";

/**
 * Server-Actions des Bankabgleichs mit Buchhaltung (Zuordnen, Zuordnung zuruecknehmen, Beleg verknuepfen, Eigenbeleg):
 * Sitzung (ohne Sitzung fester Fehler, nie "system"), Same-Origin, Organisation aus der Sitzung, Zod in den Domaindiensten,
 * feste Fehlertexte. Die Buchhaltung muss eingeschaltet sein (der Domaindienst prueft das serverseitig). Gebucht wird nur
 * ueber die Domaindienste; es gibt keinen Weg, Journalbuchungen zu bearbeiten.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import type { AssignableIncomingHit } from "@/domain/accounting/bank/suggest-debit";
import {
  acceptProposalsCore,
  assignCore,
  createRuleFromLearnedCore,
  linkReceiptCore,
  loadAssignContextCore,
  searchIncomingCore,
  ownReceiptCore,
  undoAcceptedCore,
  undoAssignmentCore,
  type AcceptRowDto,
  type AssignContextDto,
  type AssignResultDto,
  type LinkResultDto,
  type OwnReceiptResultDto,
  type UiResult,
  type UndoResultDto,
} from "@/components/bank/bank-accounting-core";

const FORBIDDEN = "Anfrage nicht zulässig.";

async function guard(): Promise<{ orgId: string; actor: string } | null> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return null;
  const org = await requireActionOrg();
  return { orgId: org.id, actor: await requireSessionActor() };
}

function refresh(): void {
  revalidatePath("/bankabgleich");
  revalidatePath("/buchhaltung/belege-fehlen");
  revalidatePath("/buchhaltung/journal");
}

export async function loadAssignContextAction(txId: unknown): Promise<UiResult<AssignContextDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  return loadAssignContextCore(g.orgId, txId);
}

/** `ownReceipt` (Empfaenger, Grund): es gibt keinen Beleg, den Eigenbeleg gleich mit anlegen. */
export async function assignAction(txId: unknown, input: unknown, ownReceipt?: unknown): Promise<UiResult<AssignResultDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await assignCore(g.orgId, g.actor, txId, input, { ownReceipt });
  if (r.ok) refresh();
  return r;
}

export async function acceptProposalsAction(input: unknown): Promise<UiResult<AcceptRowDto[]>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await acceptProposalsCore(g.orgId, g.actor, input);
  refresh();
  revalidatePath("/eingang");
  revalidatePath("/rechnungen");
  return r;
}

/** „Rückgängig“ in der Meldung nach dem Annehmen; auch ohne Buchhaltung (Kundenrechnungen). */
export async function undoAcceptedAction(input: unknown): Promise<UiResult<AcceptRowDto[]>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await undoAcceptedCore(g.orgId, g.actor, input);
  refresh();
  revalidatePath("/eingang");
  revalidatePath("/rechnungen");
  return r;
}

export async function undoAssignmentAction(txId: unknown, input: unknown): Promise<UiResult<UndoResultDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await undoAssignmentCore(g.orgId, g.actor, txId, input);
  if (r.ok) refresh();
  return r;
}

export async function linkReceiptAction(input: unknown): Promise<UiResult<LinkResultDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await linkReceiptCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function ownReceiptAction(input: unknown): Promise<UiResult<OwnReceiptResultDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await ownReceiptCore(g.orgId, g.actor, input);
  if (r.ok) {
    refresh();
    revalidatePath("/eingang");
  }
  return r;
}

export async function searchIncomingAction(txId: unknown, query: unknown): Promise<UiResult<AssignableIncomingHit[]>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  return searchIncomingCore(g.orgId, txId, query);
}

export async function createRuleFromLearnedAction(txId: unknown): Promise<UiResult<{ ruleId: string }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await createRuleFromLearnedCore(g.orgId, g.actor, txId);
  if (r.ok) {
    revalidatePath("/bankabgleich");
    revalidatePath("/einstellungen/buchhaltung/bankregeln");
  }
  return r;
}
