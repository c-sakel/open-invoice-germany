/** Session-Route: freigegebene Fassung aus dem Archiv. Die Pruefsumme wird vor der Ausgabe verglichen. */
import { NextResponse } from "next/server";
import { z } from "zod";
import { mapApiError } from "@/api/errors";
import { procedureDocFileName } from "@/domain/procedure-doc/files";
import { readVersionFile } from "@/domain/procedure-doc/files";
import { contentDispositionInline } from "@/lib/http/content-disposition";
import { validationResponse } from "@/lib/http/validation-response";
import { getActiveOrg } from "@/lib/org";
import { procedureVersionParam } from "@/schemas/procedure-doc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ version: string }> }) {
  try {
    const org = await getActiveOrg();
    const version = procedureVersionParam.parse((await params).version);
    const bytes = await readVersionFile(org.id, version);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": contentDispositionInline(procedureDocFileName(version)),
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  } catch (e) {
    if (e instanceof z.ZodError) return validationResponse(e);
    const { status, body } = mapApiError(e);
    return NextResponse.json({ error: body.error.message }, { status });
  }
}
