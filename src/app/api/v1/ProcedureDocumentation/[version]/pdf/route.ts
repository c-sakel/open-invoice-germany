/** GET /api/v1/ProcedureDocumentation/{version}/pdf: freigegebene Fassung aus dem Archiv. Scope `admin`. */
import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/api/auth";
import { type RouteSpec } from "@/api/spec";
import { procedureDocFileName } from "@/domain/procedure-doc/files";
import { readVersionFile } from "@/domain/procedure-doc/store";
import { downloadHeaders } from "@/lib/http/download-headers";
import { procedureVersionParam } from "@/schemas/procedure-doc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ version: string }>(async (_req, ctx) => {
  const version = procedureVersionParam.parse(ctx.params.version);
  const bytes = await readVersionFile(ctx.orgId, version);
  return new NextResponse(new Uint8Array(bytes), { headers: downloadHeaders(procedureDocFileName(version), "application/pdf", bytes.length) });
}, { scope: "admin" });

export const spec = {
  get: {
    path: "/api/v1/ProcedureDocumentation/{version}/pdf",
    method: "GET",
    summary: "Freigegebene Fassung der Verfahrensdokumentation als PDF",
    scope: "admin",
    response: z.unknown(),
    binary: { contentType: "application/pdf", description: "PDF, wie es bei der Freigabe abgelegt wurde; die Prüfsumme wird vor der Ausgabe verglichen." },
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 409: "Datei fehlt im Archiv oder wurde verändert." },
  },
} satisfies Record<string, RouteSpec>;
