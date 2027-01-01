/** POST: Schluessel erneuern. Der neue steht nur in dieser Antwort, der alte gilt noch `graceHours` Stunden. */
import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { rotateApiKey } from "@/domain/api-key/update";
import { InvalidOperationError, NotFoundError } from "@/domain/errors";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { describeError } from "@/lib/safe-error";
import { validationResponse } from "@/lib/http/validation-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const org = await getActiveOrg();
    const actor = await requireSessionActor();
    return NextResponse.json(await rotateApiKey(org.id, id, await req.json(), actor), { status: 201 });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof z.ZodError) return validationResponse(e);
    if (e instanceof NotFoundError) return NextResponse.json({ error: e.message }, { status: 404 });
    if (e instanceof InvalidOperationError) return NextResponse.json({ error: e.message }, { status: 409 });
    console.error("POST /api/api-keys/[id]/rotate:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
