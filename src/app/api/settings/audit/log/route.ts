/** GET /api/settings/audit/log: das gefilterte Änderungsprotokoll als Tabelle (dieselben Angaben in der Adresse wie auf der Seite). */
import { NextResponse } from "next/server";
import { ChangeLogCsvTooLargeError, changeLogCsv } from "@/domain/changelog-view/list";
import { berlinDateKey } from "@/lib/berlin-time";
import { parseChangeLogQuery, toChangeLogFilter } from "@/lib/changelog-query";
import { csvResponse } from "@/lib/http/csv-response";
import { pageRights } from "@/lib/auth/viewer-access";
import { getActiveOrg } from "@/lib/org";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const org = await getActiveOrg();
    const filter = toChangeLogFilter(parseChangeLogQuery(Object.fromEntries(new URL(req.url).searchParams)));
    return csvResponse(await changeLogCsv(org.id, filter, await pageRights()), `aenderungsprotokoll-${berlinDateKey(new Date())}.csv`);
  } catch (e) {
    if (e instanceof ChangeLogCsvTooLargeError) return NextResponse.json({ error: e.message }, { status: 413 });
    console.error("GET /api/settings/audit/log:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
