/** POST: Entscheidung auf der Zustimmungsseite. Liefert die Adresse, zu der der Browser zurueckgeht. Nur Inhaber (access-routes.ts). */
import { NextResponse } from "next/server";
import { z } from "zod";
import { connectInputSchema, decideAuthorizeRequest } from "@/domain/mcp/authorize";
import { isMcpEnabled } from "@/domain/mcp/settings";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { requireConfirmation } from "@/domain/auth/confirm";
import { ConfirmationError } from "@/domain/auth/confirm-error";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { confirmationResponse, splitProof } from "@/lib/http/confirm-response";
import { validationResponse } from "@/lib/http/validation-response";
import { getActiveOrg } from "@/lib/org";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const userId = await requireSessionActor();
    const org = await getActiveOrg();
    if (!(await isMcpEnabled(org.id))) return NextResponse.json({ error: "Der Zugang für KI-Assistenten ist ausgeschaltet." }, { status: 409 });
    const { body, proof } = splitProof(await req.json());
    const { decision } = connectInputSchema.parse(body);
    if (decision.allow && decision.access === "WRITE" && decision.irreversible) await requireConfirmation(userId, proof, { ip: clientIpFromHeaders(req.headers) ?? undefined });
    const result = await decideAuthorizeRequest(org.id, userId, body);
    return "error" in result ? NextResponse.json(result, { status: 400 }) : NextResponse.json(result, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof ConfirmationError) return confirmationResponse(e);
    if (e instanceof z.ZodError) return validationResponse(e);
    console.error("POST /api/settings/mcp/connect:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
