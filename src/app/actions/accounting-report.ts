"use server";

/**
 * Server-Actions der Auswertungen (Phase 24d): Same-Origin, Organisation und Benutzer aus der Sitzung, Zod und
 * Freigabeprüfung im Kern. Meldung markieren gibt es nur hier (nicht über REST/MCP). Jede Aktion trägt eine
 * Idempotenz-Id aus dem Formular (doppeltes Absenden = ein Eintrag).
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import { setVatElsewhere } from "@/domain/accounting/report/vat/elsewhere-mark";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";
import { reportPeriodKeySchema } from "@/schemas/accounting-report";
import { decideTenDayCore, markSubmittedCore, type MarkResultDto, type TenDayResultDto, type UiResult } from "@/components/accounting/report/report-core";

const FORBIDDEN = "Anfrage nicht zulässig.";

async function guard(): Promise<{ orgId: string; actor: string } | null> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return null;
  const org = await requireActionOrg();
  return { orgId: org.id, actor: await requireSessionActor() };
}

function refresh(): void {
  revalidatePath("/buchhaltung/auswertungen", "layout");
}

export async function markReportSubmittedAction(input: unknown): Promise<UiResult<MarkResultDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await markSubmittedCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

export async function decideTenDayAction(input: unknown): Promise<UiResult<TenDayResultDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await decideTenDayCore(g.orgId, g.actor, input);
  if (r.ok) refresh();
  return r;
}

const elsewhereInput = z.union([
  z.object({ kind: z.literal("USTVA"), year: z.number().int().min(2000).max(2999), period: reportPeriodKeySchema, done: z.boolean() }),
  z.object({ kind: z.literal("SVZ"), year: z.number().int().min(2000).max(2999), period: z.literal("SVZ"), done: z.boolean() }),
]);

/** Voranmeldung schon im alten Programm oder über die Kanzlei abgegeben: nicht mehr daran erinnern (oder doch wieder). */
export async function setVatElsewhereAction(input: unknown): Promise<ActionResult> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  try {
    const { done, ...ref } = elsewhereInput.parse(input);
    await setVatElsewhere(g.orgId, ref, done, g.actor);
    revalidatePath("/buchhaltung/umsatzsteuer");
    return { ok: true };
  } catch (e) {
    return actionError(e, "setVatElsewhereAction", "Speichern fehlgeschlagen.");
  }
}
