import { type NextRequest } from "next/server";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { euerCsv } from "@/domain/accounting/report/csv";
import { reportYearQuerySchema } from "@/schemas/accounting-report";
import { badRequest, csvResponse, withReportCsv } from "@/components/accounting/report/report-csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Anlage EÜR (Zeilen mit Aufriss) als CSV; nur mit Sitzung, nur eigene Firma. */
export async function GET(req: NextRequest) {
  const q = reportYearQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return badRequest();
  return withReportCsv(async (orgId) => {
    const report = await getEuerReport(orgId, { year: q.data.year, formYear: q.data.formYear, now: new Date() });
    return csvResponse(euerCsv(report), `euer-${q.data.year}.csv`);
  });
}
