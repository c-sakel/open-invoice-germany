import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { revokeApiKey } from "@/domain/api-key/revoke";
import { keyHasAdmin, updateApiKey } from "@/domain/api-key/update";
import { InvalidOperationError, NotFoundError, ValidationError } from "@/domain/errors";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { describeError } from "@/lib/safe-error";
import { requireConfirmation } from "@/domain/auth/confirm";
import { ConfirmationError } from "@/domain/auth/confirm-error";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { confirmationResponse, splitProof } from "@/lib/http/confirm-response";
import { validationResponse } from "@/lib/http/validation-response";
import { updateApiKeyInputSchema, type UpdateApiKeyInput } from "@/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Name, Berechtigungen, Bereiche, Adressen und Ablauf aendern; nur genannte Felder. */
export async function PATCH(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  try {
    const org = await getActiveOrg();
    const actor = await requireSessionActor();
    const { body, proof } = splitProof(await req.json());
    const input = updateApiKeyInputSchema.parse(body);
    // Nur wer `admin` dazugibt, weist sich aus; Name, Ablauf oder Adressen eines Schluessels aendern bleibt Alltag.
    if (input.scopes?.includes("admin") && !(await keyHasAdmin(org.id, id))) await requireConfirmation(actor, proof, { ip: clientIpFromHeaders(req.headers) ?? undefined });
    return NextResponse.json({ key: await updateApiKey(org.id, id, body as UpdateApiKeyInput, actor) });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof ConfirmationError) return confirmationResponse(e);
    if (e instanceof z.ZodError) return validationResponse(e);
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    if (e instanceof NotFoundError) return NextResponse.json({ error: e.message }, { status: 404 });
    if (e instanceof InvalidOperationError) return NextResponse.json({ error: e.message }, { status: 409 });
    console.error("PATCH /api/api-keys/[id]:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  try {
    const org = await getActiveOrg();
    const actor = await requireSessionActor();
    await revokeApiKey(org.id, id, actor);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof NotFoundError) {
      return NextResponse.json({ error: e.message }, { status: 404 });
    }
    console.error("DELETE /api/api-keys/[id]:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
