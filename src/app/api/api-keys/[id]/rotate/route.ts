/** POST: Schluessel erneuern. Der neue steht nur in dieser Antwort, der alte gilt noch `graceHours` Stunden. */
import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { keyHasAdmin, rotateApiKey } from "@/domain/api-key/update";
import { InvalidOperationError, NotFoundError } from "@/domain/errors";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { describeError } from "@/lib/safe-error";
import { requireConfirmation } from "@/domain/auth/confirm";
import { ConfirmationError } from "@/domain/auth/confirm-error";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { confirmationResponse, splitProof } from "@/lib/http/confirm-response";
import { validationResponse } from "@/lib/http/validation-response";
import { rotateApiKeyInputSchema, type RotateApiKeyInput } from "@/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const org = await getActiveOrg();
    const actor = await requireSessionActor();
    const { body, proof } = splitProof(await req.json());
    rotateApiKeyInputSchema.parse(body);
    // Der neue Schluessel steht im Klartext in der Antwort: mit `admin` ist das wie neu anlegen.
    if (await keyHasAdmin(org.id, id)) await requireConfirmation(actor, proof, { ip: clientIpFromHeaders(req.headers) ?? undefined });
    return NextResponse.json(await rotateApiKey(org.id, id, body as RotateApiKeyInput, actor), { status: 201 });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof ConfirmationError) return confirmationResponse(e);
    if (e instanceof z.ZodError) return validationResponse(e);
    if (e instanceof NotFoundError) return NextResponse.json({ error: e.message }, { status: 404 });
    if (e instanceof InvalidOperationError) return NextResponse.json({ error: e.message }, { status: 409 });
    console.error("POST /api/api-keys/[id]/rotate:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
