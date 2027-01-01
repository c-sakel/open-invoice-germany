import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { clearApiRequestLogs } from "@/domain/api-log/purge";
import { saveApiSettings } from "@/domain/api-log/settings";
import { describeError } from "@/lib/safe-error";
import { validationResponse } from "@/lib/http/validation-response";
import { requireSessionActor } from "@/lib/auth/require-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(req: Request) {
  try {
    const org = await getActiveOrg();
    const body: unknown = await req.json();
    const settings = await saveApiSettings(org.id, body, await requireSessionActor());
    return NextResponse.json({ settings });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return validationResponse(e);
    }
    console.error("PUT /api/settings/api-log:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}

export async function DELETE() {
  try {
    const org = await getActiveOrg();
    const deleted = await clearApiRequestLogs(org.id);
    return NextResponse.json({ deleted });
  } catch (e) {
    console.error("DELETE /api/settings/api-log:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
