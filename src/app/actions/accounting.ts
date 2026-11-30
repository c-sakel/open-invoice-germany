"use server";

/**
 * Server-Actions der Buchhaltung (Einrichtung, Jahre, Schalter, Buchungslauf, Bestandsaufbau): Same-Origin, Organisation
 * und Benutzer aus der Sitzung, Zod in der Domain bzw. im Kern. Es gibt keine Bearbeitung von Journalbuchungen.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import type { AccountingSetupPreview, AccountingSetupResult } from "@/domain/accounting/setup";
import {
  backfillCore,
  completeSetupCore,
  confirmYearCore,
  createYearCore,
  previewSetupCore,
  runPostingCore,
  setEnabledCore,
  type AccountingViewDto,
  type BackfillDto,
  type PostingRunDto,
  type UiResult,
} from "@/components/accounting/accounting-actions-core";

const FORBIDDEN = "Anfrage nicht zulässig.";

async function guard(): Promise<{ orgId: string; actor: string } | null> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return null;
  const org = await requireActionOrg();
  return { orgId: org.id, actor: await requireSessionActor() };
}

function refresh(): void {
  revalidatePath("/einstellungen/buchhaltung");
  revalidatePath("/buchhaltung/journal");
}

export async function previewAccountingSetupAction(input: unknown): Promise<UiResult<AccountingSetupPreview>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  return previewSetupCore(g.orgId, input);
}

export async function completeAccountingSetupAction(input: unknown): Promise<UiResult<AccountingSetupResult>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await completeSetupCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function setAccountingEnabledAction(input: unknown): Promise<UiResult<AccountingViewDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await setEnabledCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function createFiscalYearAction(input: unknown): Promise<UiResult<AccountingViewDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await createYearCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function confirmFiscalYearCompleteAction(input: unknown): Promise<UiResult<AccountingViewDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await confirmYearCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function runPostingNowAction(input: unknown): Promise<UiResult<PostingRunDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await runPostingCore(g.orgId, g.actor, input);
  refresh();
  return r;
}

export async function runBackfillAction(input: unknown): Promise<UiResult<BackfillDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await backfillCore(g.orgId, g.actor, input);
  refresh();
  return r;
}
