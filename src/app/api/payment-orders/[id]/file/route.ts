/** GET /api/payment-orders/{id}/file — SEPA-Überweisungsdatei herunterladen (nur eigene Firma, unverändert gespeichert). */
import { NextResponse } from "next/server";
import { getActiveOrg } from "@/lib/org";
import { InvalidOperationError, NotFoundError } from "@/domain/errors";
import { orderFile } from "@/domain/transfer/orders";
import { downloadHeaders } from "@/lib/http/download-headers";
import { jsonNoStore } from "@/lib/http/account-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const org = await getActiveOrg();
    const file = await orderFile(org.id, (await ctx.params).id);
    return new NextResponse(new Uint8Array(file.bytes), { headers: downloadHeaders(file.fileName, file.mime, file.bytes.length) });
  } catch (e) {
    if (e instanceof NotFoundError) return jsonNoStore({ error: "Nicht gefunden." }, { status: 404 });
    if (e instanceof InvalidOperationError) return jsonNoStore({ error: e.message }, { status: 409 });
    console.error("GET payment-orders Datei:", e instanceof Error ? e.name : "unbekannt");
    return jsonNoStore({ error: "Interner Fehler" }, { status: 500 });
  }
}
