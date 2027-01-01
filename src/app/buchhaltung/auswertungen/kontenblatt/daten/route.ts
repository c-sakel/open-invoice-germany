import { NextResponse, type NextRequest } from "next/server";
import { getAccountSheet } from "@/domain/accounting/report/account-sheet";
import { reportFileParamsSchema } from "@/domain/accounting/report/files/build";
import { badRequest, withReport } from "@/components/accounting/report/report-csv";
import { DRILL_LIMIT, type DrillData } from "@/components/accounting/report/result-ui";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Erste Buchungen eines Kontos im Zeitraum, für das Aufklappen in BWA und GuV. Rein lesend. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const q = reportFileParamsSchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success || q.data.account === undefined) return badRequest();
  const { account, year, period } = q.data;
  return withReport(async (orgId) => {
    const sheet = await getAccountSheet(orgId, { account, year, period, limit: DRILL_LIMIT });
    const data: DrillData = {
      total: sheet.total,
      rows: sheet.rows.map((r) => ({ id: `${r.entryId}:${r.balanceCents}`, day: r.bookingDate, number: r.entryNumber, text: r.text, document: r.document, cents: r.creditCents - r.debitCents })),
    };
    return NextResponse.json(data, { headers: { "cache-control": "no-store" } });
  });
}
