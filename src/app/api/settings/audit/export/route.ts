/**
 * Session-Route fuer die UI: Pruefer-Export als ZIP-Download (Phase 16a). Org-Pruefung ueber
 * getActiveOrg (Session-geschuetzt durch die Middleware).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { requireSessionActor } from "@/lib/auth/require-session";
import { auditExportResponse } from "@/api/audit-export-response";
import { mapApiError } from "@/api/errors";
import { validationResponse } from "@/lib/http/validation-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const org = await getActiveOrg();
    return await auditExportResponse(org.id, Object.fromEntries(new URL(req.url).searchParams), { actor: await requireSessionActor("owner"), channel: "UI" });
  } catch (e) {
    if (e instanceof z.ZodError) return validationResponse(e);
    const { status, body } = mapApiError(e);
    return NextResponse.json({ error: body.error.message }, { status });
  }
}
