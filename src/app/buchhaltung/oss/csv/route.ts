import { NextResponse, type NextRequest } from "next/server";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { getActiveOrg } from "@/lib/org";
import { describeError } from "@/lib/safe-error";
import { csvResponse } from "@/lib/http/csv-response";
import { ossOverviewCsv, ossPortalBlock, ossPortalCsv } from "@/domain/oss/csv";
import { getOssReport, OSS_RETURN_MISSING } from "@/domain/oss/report";
import { ossReturnQuerySchema } from "@/schemas/oss";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: NO_STORE });

/**
 * OSS-Meldung als Datei: mit `datei=portal` die Importdatei fuer das Portal des BZSt, sonst die eigene Uebersicht fuer
 * Tabellenprogramme. Nur mit Sitzung, nur eigene Firma; braucht keine eingeschaltete Buchhaltung.
 */
export async function GET(req: NextRequest) {
  try {
    await requireSessionActor();
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse() as NextResponse;
    throw e;
  }
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const q = ossReturnQuerySchema.safeParse(params);
  if (!q.success) return fail("Ungültige Anfrage.", 400);
  try {
    const org = await getActiveOrg();
    const report = await getOssReport(org.id, q.data);
    if (report === null) return fail(OSS_RETURN_MISSING, 404);
    const name = `${q.data.year}-Q${q.data.quarter}.csv`;
    if (params.datei !== "portal") return csvResponse(ossOverviewCsv(report), `oss-uebersicht-${name}`);
    const block = ossPortalBlock(report);
    if (block !== null) return fail(block, 409);
    // Importformat des Portals: UTF-8 ohne BOM, deshalb nicht ueber `csvResponse`.
    return new NextResponse(ossPortalCsv(report), {
      status: 200,
      headers: { ...NO_STORE, "content-type": "text/csv; charset=utf-8", "x-content-type-options": "nosniff", "content-disposition": `attachment; filename="oss-meldung-${name}"` },
    });
  } catch (e) {
    console.error("OSS-Meldung CSV:", describeError(e));
    return fail("Die Datei konnte nicht erstellt werden. Details stehen im Serverprotokoll.", 500);
  }
}
