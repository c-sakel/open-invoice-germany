"use server";

/** Server-Actions der Belegliste fuer mehrere Belege. Same-Origin, Firma und Benutzer aus der Sitzung; Pruefung im Kern. */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import { bookSureCore, markPaidCore, setCategoryCore, type BulkItemDto, type MarkPaidInput } from "@/components/incoming/incoming-bulk-core";
import type { UiResult } from "@/components/incoming/incoming-accounting-core";

type Result = UiResult<BulkItemDto[]>;

async function run(core: (orgId: string, actor: string) => Promise<Result>): Promise<Result> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return { ok: false, error: "Anfrage nicht zulässig." };
  const org = await requireActionOrg();
  const r = await core(org.id, await requireSessionActor());
  revalidatePath("/eingang");
  revalidatePath("/buchhaltung/journal");
  return r;
}

export async function bookSureAction(ids: string[]): Promise<Result> {
  return run((orgId, actor) => bookSureCore(orgId, actor, ids));
}

export async function setCategoryAction(ids: string[], categoryKey: string): Promise<Result> {
  return run((orgId, actor) => setCategoryCore(orgId, actor, { ids, categoryKey }));
}

export async function markPaidAction(input: MarkPaidInput): Promise<Result> {
  return run((orgId, actor) => markPaidCore(orgId, actor, input));
}
