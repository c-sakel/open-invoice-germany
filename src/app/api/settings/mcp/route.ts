/** PUT: Zugang fuer KI-Assistenten ein- oder ausschalten. */
import { NextResponse } from "next/server";
import { z } from "zod";
import { setMcpEnabled } from "@/domain/mcp/settings";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { validationResponse } from "@/lib/http/validation-response";
import { getActiveOrg } from "@/lib/org";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(req: Request) {
  try {
    const actor = await requireSessionActor();
    const { enabled } = z.object({ enabled: z.boolean() }).parse(await req.json());
    await setMcpEnabled((await getActiveOrg()).id, enabled, actor);
    return NextResponse.json({ enabled });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof z.ZodError) return validationResponse(e);
    console.error("PUT /api/settings/mcp:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
