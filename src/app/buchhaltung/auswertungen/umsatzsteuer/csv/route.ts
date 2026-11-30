import { type NextRequest } from "next/server";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { vatReturnCsv } from "@/domain/accounting/report/csv";
import { vatPeriodQuerySchema } from "@/schemas/accounting-report";
import { badRequest, csvResponse, withReportCsv } from "@/components/accounting/report/report-csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** USt-Voranmeldung eines Zeitraums als CSV; nur mit Sitzung, nur eigene Firma. */
export async function GET(req: NextRequest) {
  const q = vatPeriodQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return badRequest();
  return withReportCsv(async (orgId) => {
    const report = await getVatReturn(orgId, { year: q.data.year, period: q.data.period, formYear: q.data.formYear, now: new Date() });
    return csvResponse(vatReturnCsv(report), `umsatzsteuer-${q.data.year}-${q.data.period}.csv`);
  });
}
