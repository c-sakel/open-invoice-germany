/** Session-Route: Entwurf der Verfahrensdokumentation mit dem heutigen Stand. `?format=html` liefert den Text fuer Word. Speichert nichts. */
import { NextResponse } from "next/server";
import { z } from "zod";
import { mapApiError } from "@/api/errors";
import { previewProcedureDoc } from "@/domain/procedure-doc/store";
import { contentDispositionInline } from "@/lib/http/content-disposition";
import { downloadHeaders } from "@/lib/http/download-headers";
import { validationResponse } from "@/lib/http/validation-response";
import { getActiveOrg } from "@/lib/org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const query = z.object({ format: z.enum(["pdf", "html"]).default("pdf") });

export async function GET(req: Request) {
  try {
    const org = await getActiveOrg();
    const { format } = query.parse(Object.fromEntries(new URL(req.url).searchParams));
    const bytes = await previewProcedureDoc(org.id, format);
    const name = `verfahrensdokumentation-entwurf.${format}`;
    const headers =
      format === "html"
        ? downloadHeaders(name, "text/html; charset=utf-8", bytes.length)
        : { "content-type": "application/pdf", "content-disposition": contentDispositionInline(name), "x-content-type-options": "nosniff", "cache-control": "private, no-store" };
    return new NextResponse(new Uint8Array(bytes), { headers });
  } catch (e) {
    if (e instanceof z.ZodError) return validationResponse(e);
    const { status, body } = mapApiError(e);
    return NextResponse.json({ error: body.error.message }, { status });
  }
}
