import { type NextRequest } from "next/server";
import { getSummary } from "@/domain/accounting/report/summary";
import { summaryCsv } from "@/domain/accounting/report/csv";
import { reportYearQuerySchema } from "@/schemas/accounting-report";
import { badRequest, csvResponse, withReportCsv } from "@/components/accounting/report/report-csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Kurzauswertung als CSV; nur mit Sitzung, nur eigene Firma. */
export async function GET(req: NextRequest) {
  const q = reportYearQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return badRequest();
  return withReportCsv(async (orgId) => {
    const report = await getSummary(orgId, { year: q.data.year, formYear: q.data.formYear, now: new Date() });
    return csvResponse(summaryCsv(report), `kurzauswertung-${q.data.year}.csv`);
  });
}
