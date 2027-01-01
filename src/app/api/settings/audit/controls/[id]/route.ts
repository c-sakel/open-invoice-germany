/** Kontrollbericht herunterladen: PDF oder CSV (`?format=`). Nur fuer den Inhaber. */
import { NextResponse } from "next/server";
import { z } from "zod";
import { controlReportFile } from "@/domain/audit/controls/report-file";
import { NotFoundError } from "@/domain/errors";
import { validationResponse } from "@/lib/http/validation-response";
import { getActiveOrg } from "@/lib/org";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({ format: z.enum(["pdf", "csv"]).default("pdf") });

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const org = await getActiveOrg();
    const { format } = querySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
    const file = await controlReportFile(org.id, (await params).id, format);
    return new Response(new Uint8Array(file.body), { headers: { "Content-Type": file.mime, "Content-Disposition": `attachment; filename="${file.name}"`, "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof z.ZodError) return validationResponse(e);
    if (e instanceof NotFoundError) return NextResponse.json({ error: "Kontrollbericht nicht gefunden." }, { status: 404 });
    console.error("[audit-controls]", describeError(e));
    return NextResponse.json({ error: "Unerwarteter Fehler" }, { status: 500 });
  }
}
