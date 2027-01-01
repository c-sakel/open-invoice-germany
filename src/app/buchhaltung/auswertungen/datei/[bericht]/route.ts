import { NextResponse, type NextRequest } from "next/server";
import { buildReportFile, reportFileParamsSchema } from "@/domain/accounting/report/files/build";
import { isReportFileKind } from "@/domain/accounting/report/files/kinds";
import { badRequest, reportFileResponse, withReport } from "@/components/accounting/report/report-csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Auswertung als PDF (Anzeige im Browser) oder CSV (Download); nur mit Sitzung, nur eigene Firma. Offene Posten auch ohne Buchhaltung. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ bericht: string }> }): Promise<NextResponse> {
  const { bericht } = await params;
  const { format = "pdf", ...rest } = Object.fromEntries(new URL(req.url).searchParams);
  const q = reportFileParamsSchema.safeParse(rest);
  if (!isReportFileKind(bericht) || !q.success || (format !== "pdf" && format !== "csv")) return badRequest();
  return withReport(async (orgId) => reportFileResponse(await buildReportFile(orgId, { kind: bericht, format, ...q.data }, { now: new Date() })));
}
