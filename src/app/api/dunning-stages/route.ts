import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { listDunningStages, createDunningStage, DunningStageError } from "@/domain/dunning/stages";
import { describeError } from "@/lib/safe-error";
import { validationResponse } from "@/lib/http/validation-response";
import { requireSessionActor } from "@/lib/auth/require-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const org = await getActiveOrg();
  const stages = await listDunningStages(org.id);
  return NextResponse.json({ stages });
}

export async function POST(req: Request) {
  try {
    const org = await getActiveOrg();
    const body = await req.json();
    const stage = await createDunningStage(org.id, body, await requireSessionActor());
    return NextResponse.json({ stage }, { status: 201 });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return validationResponse(e);
    }
    if (e instanceof DunningStageError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    console.error("POST /api/dunning-stages:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
