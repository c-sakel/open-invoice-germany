/**
 * Session-Route fuer die UI: Ruecksicherung mit Begruendung bestaetigen (nur Inhaber). Danach gilt der jetzige Stand der Datenbank
 * als neuer Pruefstand; die Begruendung steht im Aenderungsprotokoll und im Belegarchiv.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { confirmRestoredDatabase, RestoreConfirmationError } from "@/domain/audit/confirm-restore";
import { auditRestoreConfirmSchema } from "@/schemas/audit";
import { describeError } from "@/lib/safe-error";
import { validationResponse } from "@/lib/http/validation-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const actor = await requireSessionActor("owner");
    const org = await getActiveOrg();
    const { reason } = auditRestoreConfirmSchema.parse(await req.json().catch(() => ({})));
    return NextResponse.json({ data: await confirmRestoredDatabase({ orgId: org.id, actor, reason }) });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof z.ZodError) return validationResponse(e);
    if (e instanceof RestoreConfirmationError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.code === "ARCHIVE_FAILED" ? 500 : 409 });
    console.error("[audit-chain-confirm]", describeError(e));
    return NextResponse.json({ error: "Unerwarteter Fehler" }, { status: 500 });
  }
}
