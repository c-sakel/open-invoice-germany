/** GET /api/v1/Income/{id}/file — Originaldatei einer Einnahme, nur als Download, nach Hash-Prüfung. */
import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/api/auth";
import { type RouteSpec } from "@/api/spec";
import { getIncomeFile } from "@/domain/income/receive";
import { downloadHeaders } from "@/lib/http/download-headers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => {
  const file = await getIncomeFile(ctx.orgId, ctx.params.id);
  return new NextResponse(new Uint8Array(file.bytes), { headers: downloadHeaders(file.fileName, file.mime, file.bytes.length) });
}, { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Income/{id}/file",
    method: "GET",
    summary: "Originaldatei einer Einnahme herunterladen",
    scope: "read",
    response: z.unknown(),
    binary: { contentType: "application/octet-stream", description: "Datei unverändert aus dem Archiv (Content-Disposition: attachment)." },
    errors: [401, 403, 404, 429, 500],
    errorNotes: { 404: "Auch, wenn die Einnahme keine Datei hat.", 500: "ARCHIVE_TAMPERED: Datei fehlt oder stimmt nicht mehr mit dem Hash überein; keine Ausgabe." },
  },
} satisfies Record<string, RouteSpec>;
