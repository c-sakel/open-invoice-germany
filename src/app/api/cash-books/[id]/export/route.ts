/**
 * GET /api/cash-books/<id>/export?format=pdf|csv&year=JJJJ[&month=MM]: Kassenbuch zum Ausdrucken oder als Tabelle fuer die
 * angemeldete Oberflaeche. Sitzung ueber `src/proxy.ts`, Firma aus `getActiveOrg`; fremde Kassenbuecher sind 404.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { AccountingError } from "@/domain/accounting/errors";
import { cashBookCsv, loadCashExport, renderCashBookPdf } from "@/domain/accounting/cash/export";
import { NotFoundError } from "@/domain/errors";
import { csvResponse } from "@/lib/http/csv-response";
import { getActiveOrg } from "@/lib/org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
  format: z.enum(["pdf", "csv"]),
  year: z.coerce.number().int().min(2000).max(2999),
  month: z.coerce.number().int().min(1).max(12).optional(),
});

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const q = querySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return NextResponse.json({ error: "Ungültige Anfrage" }, { status: 400 });
  try {
    const org = await getActiveOrg();
    const data = await loadCashExport(org.id, id, q.data);
    if (q.data.format === "csv") return csvResponse(cashBookCsv(data), `kassenbuch-${data.period}.csv`);
    const pdf = await renderCashBookPdf(data);
    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `inline; filename="kassenbuch-${data.period}.pdf"`,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof NotFoundError) return NextResponse.json({ error: "Nicht gefunden" }, { status: 404 });
    if (e instanceof AccountingError) return NextResponse.json({ error: "Ungültige Anfrage" }, { status: 400 });
    console.error("GET /api/cash-books/export:", e instanceof Error ? e.name : "unbekannt");
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
