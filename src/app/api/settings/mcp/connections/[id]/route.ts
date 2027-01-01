/** DELETE: einen verbundenen KI-Assistenten trennen. Wirkt sofort. */
import { NextResponse } from "next/server";
import { NotFoundError } from "@/domain/errors";
import { disconnect } from "@/domain/mcp/connections";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { getActiveOrg } from "@/lib/org";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const actor = await requireSessionActor();
    await disconnect((await getActiveOrg()).id, id, actor);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof NotFoundError) return NextResponse.json({ error: e.message }, { status: 404 });
    console.error("DELETE /api/settings/mcp/connections/[id]:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
