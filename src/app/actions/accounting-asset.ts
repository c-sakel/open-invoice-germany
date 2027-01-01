"use server";

/**
 * Server-Actions fuer Anlagen, AfA-Lauf, Wertabgabe und Meldeeinstellungen (Phase 24d): Same-Origin, Organisation und
 * Benutzer aus der Sitzung, Zod und Freigabepruefung im Kern. Jede Schreib-Action traegt eine Idempotenz-Id aus dem
 * Formular (doppeltes Absenden = ein Ergebnis).
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import type { Access } from "@/lib/auth/roles";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import {
  bookWithdrawalCore,
  cancelAssetCore,
  createAssetCore,
  disposeAssetCore,
  extendChartCore,
  reverseDepreciationCore,
  runDepreciationCore,
  setFiscalYearVatCore,
  setZmPeriodCore,
  type AssetCreatedDto,
  type AssetDisposedDto,
  type ChartExtendDto,
  type DepreciationRunDto,
  type UiResult,
  type VatYearDto,
  type WithdrawalBookedDto,
} from "@/components/accounting/asset/asset-core";
import type { ZmPeriod } from "@/schemas/accounting-report";

const FORBIDDEN = "Anfrage nicht zulässig.";

async function guard(level: Access = "work"): Promise<{ orgId: string; actor: string } | null> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return null;
  const org = await requireActionOrg(level);
  return { orgId: org.id, actor: await requireSessionActor(level) };
}

function refresh(): void {
  revalidatePath("/buchhaltung/anlagen");
  revalidatePath("/buchhaltung/anlagen/afa");
  revalidatePath("/buchhaltung/wertabgabe");
  revalidatePath("/buchhaltung/journal");
  revalidatePath("/buchhaltung/perioden");
  revalidatePath("/einstellungen/buchhaltung");
}

export async function createAssetAction(input: unknown): Promise<UiResult<AssetCreatedDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await createAssetCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function disposeAssetAction(input: unknown): Promise<UiResult<AssetDisposedDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await disposeAssetCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function cancelAssetAction(input: unknown): Promise<UiResult<{ date: string; replayed: boolean }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await cancelAssetCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function runDepreciationAction(input: unknown): Promise<UiResult<DepreciationRunDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await runDepreciationCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function reverseDepreciationAction(input: unknown): Promise<UiResult<{ date: string; shifted: boolean; replayed: boolean }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await reverseDepreciationCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function bookWithdrawalAction(input: unknown): Promise<UiResult<WithdrawalBookedDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await bookWithdrawalCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function setFiscalYearVatAction(input: unknown): Promise<UiResult<VatYearDto>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await setFiscalYearVatCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function setZmPeriodAction(input: unknown): Promise<UiResult<{ zmPeriod: ZmPeriod | null }>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await setZmPeriodCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function extendChartAction(input: unknown): Promise<UiResult<ChartExtendDto>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await extendChartCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}
