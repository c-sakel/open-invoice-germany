"use server";

/**
 * Server-Actions der Buchhaltung (Einrichtung, Jahre, Schalter, Buchungslauf, Bestandsaufbau): Same-Origin, Organisation
 * und Benutzer aus der Sitzung, Zod in der Domain bzw. im Kern. Es gibt keine Bearbeitung von Journalbuchungen.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import type { Access } from "@/lib/auth/roles";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import type { AccountingSetupPreview, AccountingSetupResult } from "@/domain/accounting/setup";
import {
  addAccountCore,
  backfillCore,
  bookNextOpenMonthCore,
  clarifyCountCore,
  closePeriodCore,
  type ClosedPeriodDto,
  answerZeroRateCore,
  changeStartCore,
  completeSetupCore,
  confirmIstCreditCore,
  confirmYearCore,
  createManualEntryCore,
  createYearLikeLastCore,
  dismissTaskCore,
  handOverPeriodCore,
  previewIstCreditCore,
  previewSetupCore,
  reopenPeriodCore,
  resolveManuallyCore,
  retryClarifyCore,
  reverseEntryCore,
  runPostingCore,
  setEnabledCore,
  setTaxationCore,
  type AccountingViewDto,
  type AddedAccountDto,
  type BackfillDto,
  type IstCreditPreviewResult,
  type ManualEntryDto,
  type PostingRunDto,
  type ResolvedDto,
  type RetryDto,
  type ReversedDto,
  type UiResult,
} from "@/components/accounting/accounting-actions-core";

const FORBIDDEN = "Anfrage nicht zulässig.";

async function guard(level: Access = "work"): Promise<{ orgId: string; actor: string } | null> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return null;
  const org = await requireActionOrg(level);
  return { orgId: org.id, actor: await requireSessionActor(level) };
}

function refresh(): void {
  revalidatePath("/einstellungen/buchhaltung");
  revalidatePath("/buchhaltung/journal");
  revalidatePath("/buchhaltung/klaeren");
  revalidatePath("/buchhaltung/perioden");
  revalidatePath("/buchhaltung/handbuchung");
}

export async function previewAccountingSetupAction(input: unknown): Promise<UiResult<AccountingSetupPreview>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  return previewSetupCore(g.orgId, input);
}

export async function completeAccountingSetupAction(input: unknown): Promise<UiResult<AccountingSetupResult>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await completeSetupCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function changeBookkeepingStartAction(input: unknown): Promise<UiResult<AccountingViewDto>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await changeStartCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function answerZeroRateQuestionAction(input: unknown): Promise<UiResult<{ account: number; released: number }>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await answerZeroRateCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function setAccountingEnabledAction(input: unknown): Promise<UiResult<AccountingViewDto>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await setEnabledCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function createYearLikeLastAction(input: unknown): Promise<UiResult<AccountingViewDto>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await createYearLikeLastCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function setTaxationAction(input: unknown): Promise<UiResult<AccountingViewDto>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await setTaxationCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function confirmFiscalYearCompleteAction(input: unknown): Promise<UiResult<AccountingViewDto>> {
  const g = await guard("owner");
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
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await backfillCore(g.orgId, g.actor, input);
  refresh();
  return r;
}

/* ---------- Buchungen klären, Perioden, Handbuchung (Phase 24b2): jede Action mit Sitzung, Origin-Pruefung und serverseitiger Freigabepruefung im Kern ---------- */

export async function retryClarifyAction(input: unknown): Promise<UiResult<RetryDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await retryClarifyCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

/** Ergänzt den Kontenrahmen, auch um Steuerkonten: dieselbe Stufe wie `extendChartAction`. */
export async function addMissingAccountAction(input: unknown): Promise<UiResult<AddedAccountDto>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await addAccountCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function bookNextOpenMonthAction(input: unknown): Promise<UiResult<{ bookingDay: string }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await bookNextOpenMonthCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function resolveTaskManuallyAction(input: unknown): Promise<UiResult<ResolvedDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await resolveManuallyCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function previewIstCreditAction(input: unknown): Promise<UiResult<IstCreditPreviewResult>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  return previewIstCreditCore(g.orgId, input);
}

export async function confirmIstCreditAction(input: unknown): Promise<UiResult<ResolvedDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await confirmIstCreditCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function dismissTaskAction(input: unknown): Promise<UiResult<{ id: string }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await dismissTaskCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

/** Zaehler der Navigation (blockierte Aufgaben); ohne gueltigen Ursprung 0. */
export async function loadClarifyCountAction(): Promise<{ enabled: boolean; count: number }> {
  const g = await guard("read");
  if (!g) return { enabled: false, count: 0 };
  return clarifyCountCore(g.orgId);
}

export async function closePeriodAction(input: unknown): Promise<UiResult<ClosedPeriodDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await closePeriodCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function reopenPeriodAction(input: unknown): Promise<UiResult<null>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await reopenPeriodCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function handOverPeriodAction(input: unknown): Promise<UiResult<null>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await handOverPeriodCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function createManualEntryAction(input: unknown): Promise<UiResult<ManualEntryDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await createManualEntryCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function reverseEntryAction(input: unknown): Promise<UiResult<ReversedDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await reverseEntryCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}
