/** GET /api/settings/api-log/csv: das gefilterte Anfrageprotokoll als Tabelle (dieselben Angaben in der Adresse wie auf der Seite). */
import { NextResponse } from "next/server";
import { getActiveOrg } from "@/lib/org";
import { apiLogCsv } from "@/domain/api-log/csv";
import { apiCallerNames } from "@/domain/api-log/callers";
import { parseLogQuery, toLogFilter } from "@/lib/api-log-query";
import { berlinDateKey } from "@/lib/berlin-time";
import { csvResponse } from "@/lib/http/csv-response";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const org = await getActiveOrg();
    const filter = toLogFilter(parseLogQuery(Object.fromEntries(new URL(req.url).searchParams)));
    return csvResponse(await apiLogCsv(org.id, filter, await apiCallerNames(org.id)), `api-protokoll-${berlinDateKey(new Date())}.csv`);
  } catch (e) {
    console.error("GET /api/settings/api-log/csv:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
