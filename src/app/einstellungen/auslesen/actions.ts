"use server";

/**
 * Server-Actions der Einstellungen „Belege auslesen“: Same-Origin, Organisation und Benutzer aus der Sitzung, Zod in der
 * Domain. Der Schlüssel wird nie zurückgegeben.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import {
  disableExtractionCore,
  enableExtractionCore,
  saveExtractionCore,
  testExtractionCore,
  type ExtractionClientView,
  type UiResult,
} from "@/components/extraction/extraction-actions-core";

const FORBIDDEN = "Anfrage nicht zulässig.";

async function guard(): Promise<{ orgId: string; actor: string } | null> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return null;
  const org = await requireActionOrg("owner");
  return { orgId: org.id, actor: await requireSessionActor("owner") };
}

function refresh(): void {
  revalidatePath("/einstellungen/auslesen");
}

export async function saveExtractionSettingsAction(input: unknown): Promise<UiResult<ExtractionClientView>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await saveExtractionCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function testExtractionConnectionAction(): Promise<UiResult<{ ok: boolean; message: string | null; view: ExtractionClientView }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await testExtractionCore(g.orgId, g.actor);
  refresh();
  return r;
}

export async function enableExtractionAction(input: unknown): Promise<UiResult<ExtractionClientView>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await enableExtractionCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function disableExtractionAction(): Promise<UiResult<ExtractionClientView>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await disableExtractionCore(g.orgId, g.actor);
  if (r.ok) refresh();
  return r;
}
