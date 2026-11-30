import { type NextRequest } from "next/server";
import { AccountingError } from "@/domain/accounting/errors";
import { getZmReport } from "@/domain/accounting/report/zm/report";
import { zmCsv } from "@/domain/accounting/report/zm/csv";
import { zmOverviewCsv } from "@/domain/accounting/report/csv";
import { vatPeriodQuerySchema } from "@/schemas/accounting-report";
import { badRequest, csvResponse, withReportCsv, zmPortalResponse } from "@/components/accounting/report/report-csv";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NOT_ENDED = "Die Portal-Datei gibt es erst nach Ende des Meldezeitraums; die Prüfansicht ist jederzeit verfügbar.";
const BLOCKED = "Die Datei ist gesperrt: Es gibt Klärposten (fehlende oder ungültige USt-IdNr.) oder keine Meldepflicht. Bitte zuerst klären.";

/**
 * Zusammenfassende Meldung als CSV: ohne Parameter die Importdatei für das Portal (gesperrt bei Klärposten und für
 * Kleinunternehmer), mit `ansicht=pruef` die Prüfansicht mit allen Hinweisen. Nur mit Sitzung, nur eigene Firma.
 */
export async function GET(req: NextRequest) {
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const q = vatPeriodQuerySchema.safeParse(params);
  if (!q.success) return badRequest();
  const overview = params.ansicht === "pruef";
  return withReportCsv(async (orgId) => {
    const report = await getZmReport(orgId, { year: q.data.year, period: q.data.period, now: new Date() });
    if (overview) return csvResponse(zmOverviewCsv(report), `zm-pruefansicht-${q.data.year}-${q.data.period}.csv`);
    if (report.smallBusiness) return NextResponse.json({ error: BLOCKED }, { status: 409, headers: { "cache-control": "no-store" } });
    if (!report.complete) return NextResponse.json({ error: NOT_ENDED }, { status: 409, headers: { "cache-control": "no-store" } });
    try {
      return zmPortalResponse(zmCsv(report), `zm-${q.data.year}-${q.data.period}.csv`);
    } catch (e) {
      if (e instanceof AccountingError && e.code === "VALIDATION") return NextResponse.json({ error: BLOCKED }, { status: 409, headers: { "cache-control": "no-store" } });
      throw e;
    }
  });
}
