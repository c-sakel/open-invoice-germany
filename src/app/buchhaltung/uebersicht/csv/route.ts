import { NextResponse, type NextRequest } from "next/server";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { getActiveOrg } from "@/lib/org";
import { csvResponse } from "@/lib/http/csv-response";
import { describeError } from "@/lib/safe-error";
import { financeOverview, financeQuerySchema } from "@/domain/reporting/finance-overview";
import { financeCsv } from "@/components/finance/finance-ui";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

/** Monatstabelle der Finanzübersicht als CSV; nur mit Sitzung, nur eigene Firma. */
export async function GET(req: NextRequest) {
  try {
    await requireSessionActor();
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    throw e;
  }
  const q = financeQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return NextResponse.json({ error: "Ungültige Anfrage." }, { status: 400, headers: NO_STORE });
  try {
    const org = await getActiveOrg();
    return csvResponse(financeCsv(await financeOverview(org.id, q.data)), `finanzuebersicht-${q.data.year}.csv`);
  } catch (e) {
    console.error("Finanzübersicht CSV:", describeError(e));
    return NextResponse.json({ error: "Die Datei konnte nicht erstellt werden. Details stehen im Serverprotokoll." }, { status: 500, headers: NO_STORE });
  }
}
