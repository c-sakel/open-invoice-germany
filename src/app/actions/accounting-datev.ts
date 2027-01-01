"use server";

/** Server-Actions der Seite „DATEV-Stapel“: Same-Origin, Organisation und Benutzer aus der Sitzung, Zod im Kern. */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import type { Access } from "@/lib/auth/roles";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import type { UiResult } from "@/components/accounting/accounting-actions-core";
import { previewBatchCore, runBatchCore, saveBatchSettingsCore, setCreditorAccountCore } from "@/components/accounting/datev/batch-core";
import type { CreditorSettings } from "@/domain/accounting/datev/creditors";
import type { JournalBatchPlan } from "@/domain/accounting/datev/batch";
import type { HistoryRowDto } from "@/domain/export/datev/ui";

const FORBIDDEN = { ok: false, error: "Anfrage nicht zulässig." } as const;

async function guard(level: Access = "work"): Promise<{ orgId: string; actor: string } | null> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return null;
  const org = await requireActionOrg(level);
  return { orgId: org.id, actor: await requireSessionActor(level) };
}

function refresh(): void {
  revalidatePath("/buchhaltung/datev");
  revalidatePath("/buchhaltung/perioden");
}

export async function previewDatevBatchAction(input: unknown): Promise<UiResult<JournalBatchPlan>> {
  const g = await guard();
  return g ? previewBatchCore(g.orgId, input) : FORBIDDEN;
}

export async function runDatevBatchAction(input: unknown): Promise<UiResult<HistoryRowDto>> {
  const g = await guard();
  if (!g) return FORBIDDEN;
  const r = await runBatchCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function saveDatevBatchSettingsAction(input: unknown): Promise<UiResult<CreditorSettings>> {
  const g = await guard("owner");
  if (!g) return FORBIDDEN;
  const r = await saveBatchSettingsCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function setDatevCreditorAction(input: unknown): Promise<UiResult<null>> {
  const g = await guard();
  if (!g) return FORBIDDEN;
  const r = await setCreditorAccountCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}
