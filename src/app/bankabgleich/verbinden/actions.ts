"use server";

/**
 * Server-Actions von „Konto verbinden“: Same-Origin, Organisation und Benutzer aus der Sitzung. Zugangsdaten werden nur
 * angenommen, nie zurueckgegeben. Die Banksuche bleibt auf diesem Server (Verzeichnis liegt bei) und wird nicht gespeichert.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import { searchBanks, type BankHit } from "@/domain/bank-directory/search";
import type { UiResult } from "@/components/bank-fetch/bank-fetch-core";
import { connectFeedCore, disconnectFeedCore, fetchFeedsCore, selectFeedAccountsCore, type FeedConnectedUi, type FeedFetchUi } from "@/components/bank-fetch/feed-core";
import { FORBIDDEN_TEXT } from "@/components/bank-fetch/bank-fetch-ui";

async function guard(level: "owner" | "work"): Promise<{ orgId: string; actor: string } | null> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return null;
  const org = await requireActionOrg(level);
  return { orgId: org.id, actor: await requireSessionActor(level) };
}

function refresh(): void {
  revalidatePath("/bankabgleich");
  revalidatePath("/bankabgleich/verbinden");
}

export async function searchBanksAction(raw: unknown): Promise<BankHit[]> {
  if (!(await guard("work"))) return [];
  const q = z.string().max(100).safeParse(raw);
  return q.success ? searchBanks(q.data) : [];
}

export async function connectFeedAction(kind: unknown, input: unknown): Promise<UiResult<FeedConnectedUi>> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN_TEXT };
  const r = await connectFeedCore(g.orgId, g.actor, kind, input);
  if (r.ok) refresh();
  return r;
}

/** `null` = alle Verbindungen ohne PIN. */
export async function fetchFeedsAction(id: unknown): Promise<UiResult<FeedFetchUi>> {
  const g = await guard("work");
  if (!g) return { ok: false, error: FORBIDDEN_TEXT };
  const r = await fetchFeedsCore(g.orgId, g.actor, id);
  refresh();
  return r;
}

export async function disconnectFeedAction(id: unknown): Promise<UiResult> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN_TEXT };
  const r = await disconnectFeedCore(g.orgId, g.actor, id);
  if (r.ok) refresh();
  return r;
}

export async function selectFeedAccountsAction(id: unknown, accountIds: unknown): Promise<UiResult> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN_TEXT };
  const r = await selectFeedAccountsCore(g.orgId, g.actor, id, accountIds);
  if (r.ok) refresh();
  return r;
}
