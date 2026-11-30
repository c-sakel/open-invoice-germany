/** GET /api/v1/Accounting/Report/Zm/csv — ZM-Datei für den Import im Portal des Bundeszentralamts (UTF-8 ohne BOM, CSV-Version 3.0). */
import { NextResponse } from "next/server";
import { withApi } from "@/api/auth";
import type { RouteSpec } from "@/api/spec";
import { readZmCsv } from "@/api/accounting-report-actions";
import { zmQuerySchema } from "@/schemas/accounting-report-api";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const { bytes, filename } = await readZmCsv(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams));
  return new NextResponse(Buffer.from(bytes), {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "x-content-type-options": "nosniff",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
    },
  });
}, { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/Report/Zm/csv",
    method: "GET",
    summary: "ZM-Datei für den Import im Portal des Bundeszentralamts für Steuern (year, period): UTF-8 ohne BOM, CSV-Version 3.0, je Zeile USt-IdNr., ganze Euro und Art; Summe 0 entfällt. Die Datei gibt es erst nach Ende des Meldezeitraums und nicht für Kleinunternehmer; Klärposten (fehlende USt-IdNr.) und mehr als 1.500 Zeilen verhindern sie. Vorerfassung, die Datei wird nicht automatisch übermittelt",
    scope: "read",
    request: { query: zmQuerySchema },
    response: z.unknown(),
    binary: { contentType: "text/csv", description: "ZM-CSV (UTF-8 ohne BOM, Dateiname zm-<Jahr>-<Zeitraum>.csv)." },
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Parameter ungültig oder Klärposten (VALIDATION, fehlende USt-IdNr.).", 409: "NOT_ENABLED, ZM_PERIOD_MISSING, ZM_NOT_ENDED, ZM_SMALL_BUSINESS, ZM_TOO_MANY_LINES u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
