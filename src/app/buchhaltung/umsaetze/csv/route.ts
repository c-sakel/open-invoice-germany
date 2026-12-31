import { NextResponse, type NextRequest } from "next/server";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { getActiveOrg } from "@/lib/org";
import { csvResponse } from "@/lib/http/csv-response";
import { describeError } from "@/lib/safe-error";
import { breakdownCsv } from "@/domain/reporting/breakdown";
import { BY_PARAM, readBreakdownParams } from "@/components/reporting/breakdown-ui";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Alle Zeilen der Auswahl als CSV; nur mit Sitzung, nur eigene Firma. */
export async function GET(req: NextRequest) {
  try {
    await requireSessionActor();
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    throw e;
  }
  try {
    const org = await getActiveOrg();
    const { csv, by, period } = await breakdownCsv(org.id, readBreakdownParams(Object.fromEntries(new URL(req.url).searchParams)).query);
    return csvResponse(csv, `auswertung-${BY_PARAM[by]}-${period.fromDay}-${period.toDay}.csv`);
  } catch (e) {
    console.error("Umsätze und Ausgaben CSV:", describeError(e));
    return NextResponse.json({ error: "Die Datei konnte nicht erstellt werden. Details stehen im Serverprotokoll." }, { status: 500, headers: { "cache-control": "no-store" } });
  }
}
