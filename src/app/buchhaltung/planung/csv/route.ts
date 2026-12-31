import { NextResponse, type NextRequest } from "next/server";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { getActiveOrg } from "@/lib/org";
import { csvResponse } from "@/lib/http/csv-response";
import { describeError } from "@/lib/safe-error";
import { planCompare, planCsv, planYearSchema } from "@/domain/planning/plan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

/** Plan und Ist je Gruppe und Monat als CSV; nur mit Sitzung, nur eigene Firma. */
export async function GET(req: NextRequest) {
  try {
    await requireSessionActor();
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    throw e;
  }
  const year = planYearSchema.safeParse(new URL(req.url).searchParams.get("year") ?? undefined);
  if (!year.success) return NextResponse.json({ error: "Ungültige Anfrage." }, { status: 400, headers: NO_STORE });
  try {
    const org = await getActiveOrg();
    return csvResponse(planCsv(await planCompare(org.id, year.data)), `planung-${year.data}.csv`);
  } catch (e) {
    console.error("Planung CSV:", describeError(e));
    return NextResponse.json({ error: "Die Datei konnte nicht erstellt werden. Details stehen im Serverprotokoll." }, { status: 500, headers: NO_STORE });
  }
}
