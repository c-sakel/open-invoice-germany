/**
 * GET /api/datev/<id>/receipts — Belegpaket eines Stapels aus dem Journal fuer die eingeloggte Oberflaeche (Session-Auth ueber
 * `src/proxy.ts`, Organisation aus der Sitzung). Die Bearer-Variante ist `GET /api/v1/Accounting/DatevBatch/{id}/receipts`.
 */
import { NextResponse } from "next/server";
import { getActiveOrg } from "@/lib/org";
import { buildReceiptPackage } from "@/domain/accounting/datev/receipts";
import { DatevExportError } from "@/domain/export/datev/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const org = await getActiveOrg();
    const { bytes, filename } = await buildReceiptPackage(org.id, id);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "content-type": "application/zip",
        "content-length": String(bytes.length),
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof DatevExportError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("GET /api/datev receipts:", e instanceof Error ? e.name : "unbekannt");
    return NextResponse.json({ error: "Download fehlgeschlagen." }, { status: 500 });
  }
}
