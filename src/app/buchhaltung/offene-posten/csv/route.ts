import { NextResponse, type NextRequest } from "next/server";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { getActiveOrg } from "@/lib/org";
import { csvResponse } from "@/lib/http/csv-response";
import { describeError } from "@/lib/safe-error";
import { openItemsCsv } from "@/domain/reporting/open-items";
import { readOpenParams } from "@/components/reporting/open-items-ui";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Alle offenen Posten der Auswahl als CSV; nur mit Sitzung, nur eigene Firma. */
export async function GET(req: NextRequest) {
  try {
    await requireSessionActor();
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    throw e;
  }
  try {
    const org = await getActiveOrg();
    const { csv, asOf, side } = await openItemsCsv(org.id, readOpenParams(Object.fromEntries(new URL(req.url).searchParams)).query);
    return csvResponse(csv, `offene-posten-${side === "PAYABLE" ? "lieferanten" : "kunden"}-${asOf}.csv`);
  } catch (e) {
    console.error("Offene Posten CSV:", describeError(e));
    return NextResponse.json({ error: "Die Datei konnte nicht erstellt werden. Details stehen im Serverprotokoll." }, { status: 500, headers: { "cache-control": "no-store" } });
  }
}
