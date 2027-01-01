/** GET /api/settings/audit/packages/<id>/file: fertiges Prüfpaket als ZIP, gestreamt (nur Inhaber). */
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { getActiveOrg } from "@/lib/org";
import { openAuditPackage } from "@/domain/audit/packages";
import { NotFoundError } from "@/domain/errors";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const org = await getActiveOrg();
    const { stream, size, fileName } = await openAuditPackage(org.id, id);
    return new NextResponse(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: {
        "content-type": "application/zip",
        "content-length": String(size),
        "content-disposition": `attachment; filename="${fileName}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof NotFoundError) return NextResponse.json({ error: e.message }, { status: 404 });
    console.error("GET /api/settings/audit/packages/file:", describeError(e));
    return NextResponse.json({ error: "Download fehlgeschlagen." }, { status: 500 });
  }
}
