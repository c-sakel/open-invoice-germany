import { type NextRequest } from "next/server";
import { buildJournalExport } from "@/domain/accounting/report/journal-export";
import { reportYearQuerySchema } from "@/schemas/accounting-report";
import { badRequest, withReportCsv, zipResponse } from "@/components/accounting/report/report-csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Journal-Export eines Jahres für die Kanzlei (ZIP); nur mit Sitzung, nur eigene Firma. */
export async function GET(req: NextRequest) {
  const q = reportYearQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return badRequest();
  return withReportCsv(async (orgId) => {
    const file = await buildJournalExport(orgId, q.data.year);
    return zipResponse(file.bytes, file.filename);
  });
}
