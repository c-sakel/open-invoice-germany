"use server";

/** Server-Actions der lernenden Buchungsvorschläge: Same-Origin, Organisation und Benutzer aus der Sitzung, Prüfung im Kern. */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import { forgetSupplierCore, pinSupplierCore } from "@/components/incoming/incoming-learning-core";
import type { UiResult } from "@/components/incoming/incoming-accounting-core";

const FORBIDDEN = "Anfrage nicht zulässig.";

async function run(core: typeof pinSupplierCore, input: unknown): Promise<UiResult<null>> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return { ok: false, error: FORBIDDEN };
  const org = await requireActionOrg();
  const r = await core(org.id, await requireSessionActor(), input);
  if (r.ok) {
    revalidatePath("/eingang", "layout");
    revalidatePath("/einstellungen/buchhaltung/bankregeln");
  }
  return r;
}

export async function pinSupplierAction(incomingInvoiceId: unknown): Promise<UiResult<null>> {
  return run(pinSupplierCore, incomingInvoiceId);
}

export async function forgetSupplierAction(input: unknown): Promise<UiResult<null>> {
  return run(forgetSupplierCore, input);
}
