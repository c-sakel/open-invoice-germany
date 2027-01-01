"use server";

/**
 * Server-Actions der Einstellungen Geldkonten und Bankregeln (Phase 24c): Same-Origin, Sitzung, Zod und Freigabepruefung
 * im Kern. Die Autobuchung je Regel schaltet nur diese Oberflaeche (Bestaetigung und Obergrenze Pflicht); REST und MCP
 * kennen weder den Schalter noch die IBAN-Zuordnung.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import {
  archiveBankRuleCore,
  createBankRuleCore,
  setLedgerIbanCore,
  setRuleAutoBookCore,
  updateBankRuleCore,
  type UiResult,
} from "@/components/accounting/bank-cash-core";

const FORBIDDEN = "Anfrage nicht zulässig.";

async function guard(): Promise<{ orgId: string; actor: string } | null> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return null;
  const org = await requireActionOrg("owner");
  return { orgId: org.id, actor: await requireSessionActor("owner") };
}

function refresh(): void {
  revalidatePath("/einstellungen/buchhaltung/geldkonten");
  revalidatePath("/einstellungen/buchhaltung/bankregeln");
  revalidatePath("/bankabgleich");
}

export async function setLedgerIbanAction(input: unknown): Promise<UiResult<{ ibanMasked: string | null; changed: boolean }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await setLedgerIbanCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function createBankRuleAction(input: unknown): Promise<UiResult<{ id: string; replayed: boolean }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await createBankRuleCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function updateBankRuleAction(input: unknown): Promise<UiResult<{ id: string; changed: boolean }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await updateBankRuleCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function archiveBankRuleAction(input: unknown): Promise<UiResult<{ changed: boolean }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await archiveBankRuleCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function setRuleAutoBookAction(input: unknown): Promise<UiResult<{ autoBook: boolean; changed: boolean }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await setRuleAutoBookCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}
