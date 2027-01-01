"use server";

/**
 * Server-Actions des Kassenbuchs (Phase 24c): Same-Origin, Organisation und Benutzer aus der Sitzung, Zod und
 * Freigabepruefung im Kern. Jede Buchung traegt eine Idempotenz-Id aus dem Formular (doppeltes Absenden = ein Eintrag).
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import type { Access } from "@/lib/auth/roles";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import {
  addCashEntryCore,
  archiveCashBookCore,
  countCashCore,
  createCashBookCore,
  missingReceiptsCountCore,
  loadCashReceiptCore,
  reverseCashEntryCore,
  startCashCore,
  type CashCountDto,
  type CashEntryDto,
  type CashReceiptDto,
  type StartCashDto,
  type UiResult,
} from "@/components/accounting/bank-cash-core";

const FORBIDDEN = "Anfrage nicht zulässig.";

async function guard(level: Access = "work"): Promise<{ orgId: string; actor: string } | null> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return null;
  const org = await requireActionOrg(level);
  return { orgId: org.id, actor: await requireSessionActor(level) };
}

function refresh(): void {
  revalidatePath("/buchhaltung/kasse");
  revalidatePath("/buchhaltung/journal");
  revalidatePath("/buchhaltung/klaeren");
  revalidatePath("/buchhaltung/perioden");
  revalidatePath("/buchhaltung/belege-fehlen");
}

export async function createCashBookAction(input: unknown): Promise<UiResult<{ id: string; name: string }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await createCashBookCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

/** Kasse in einem Schritt: Kassenbuch und, falls Geld darin liegt, der Anfangsbestand. */
export async function startCashAction(input: unknown): Promise<UiResult<StartCashDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await startCashCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

/** Angaben eines eben hochgeladenen Belegs zur Vorbelegung. */
export async function loadCashReceiptAction(id: unknown): Promise<UiResult<CashReceiptDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  return loadCashReceiptCore(g.orgId, id);
}

export async function archiveCashBookAction(input: unknown): Promise<UiResult<{ changed: boolean }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await archiveCashBookCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function addCashEntryAction(input: unknown): Promise<UiResult<CashEntryDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await addCashEntryCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function reverseCashEntryAction(input: unknown): Promise<UiResult<CashEntryDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await reverseCashEntryCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function countCashAction(input: unknown): Promise<UiResult<CashCountDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await countCashCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

/** Zaehler "Belege fehlen" der Navigation; ohne gueltigen Ursprung 0. */
export async function loadMissingReceiptsCountAction(): Promise<{ enabled: boolean; count: number }> {
  const g = await guard("read");
  if (!g) return { enabled: false, count: 0 };
  return missingReceiptsCountCore(g.orgId);
}
