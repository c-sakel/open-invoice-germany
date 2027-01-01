import { NextResponse, type NextRequest } from "next/server";
import { timeFilterOf } from "@/domain/time/query";
import { timesCsv, timesCsvName } from "@/domain/time/report";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { csvResponse } from "@/lib/http/csv-response";
import { getActiveOrg } from "@/lib/org";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Gefilterte Zeiten als CSV; nur mit Sitzung, nur eigene Firma. */
export async function GET(req: NextRequest) {
  try {
    await requireSessionActor();
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    throw e;
  }
  try {
    const org = await getActiveOrg();
    const filter = timeFilterOf(Object.fromEntries(new URL(req.url).searchParams));
    return csvResponse(await timesCsv(org.id, filter), timesCsvName(filter));
  } catch (e) {
    console.error("Zeiten CSV:", describeError(e));
    return NextResponse.json({ error: "Die Datei konnte nicht erstellt werden. Details stehen im Serverprotokoll." }, { status: 500, headers: { "cache-control": "no-store" } });
  }
}
