import { type NextRequest } from "next/server";
import { getAccountBalances } from "@/domain/accounting/report/balances";
import { balancesCsv } from "@/domain/accounting/report/journal-export";
import { reportYearQuerySchema } from "@/schemas/accounting-report";
import { badRequest, csvResponse, withReportCsv } from "@/components/accounting/report/report-csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Summen- und Saldenliste als CSV; nur mit Sitzung, nur eigene Firma. */
export async function GET(req: NextRequest) {
  const q = reportYearQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return badRequest();
  return withReportCsv(async (orgId) => csvResponse(balancesCsv(await getAccountBalances(orgId, q.data.year)), `summen-und-salden-${q.data.year}.csv`));
}
