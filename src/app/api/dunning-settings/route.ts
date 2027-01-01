import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { loadDunningSettings, saveDunningSettings } from "@/domain/dunning/settings";
import { describeError } from "@/lib/safe-error";
import { validationResponse } from "@/lib/http/validation-response";
import { requireSessionActor } from "@/lib/auth/require-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const org = await getActiveOrg();
  const settings = await loadDunningSettings(org.id);
  return NextResponse.json({ settings });
}

export async function PUT(req: Request) {
  try {
    const org = await getActiveOrg();
    const body = await req.json();
    const settings = await saveDunningSettings(org.id, body, await requireSessionActor());
    return NextResponse.json({ settings });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return validationResponse(e);
    }
    console.error("PUT /api/dunning-settings:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
