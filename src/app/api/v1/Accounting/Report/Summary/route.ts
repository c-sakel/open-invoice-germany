/** GET /api/v1/Accounting/Report/Summary — Kurzauswertung (Einnahmen und Ausgaben nach Kategorie und Monat) eines Jahres, keine BWA. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readSummary } from "@/api/accounting-report-actions";
import { summarySchema } from "@/api/serializers/accounting-report";
import { reportYearQuerySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readSummary(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/Report/Summary",
    method: "GET",
    summary: "Kurzauswertung eines Jahres (year, optional formYear): Betriebseinnahmen und -ausgaben nach Kategorie und Monat mit Summe und Vorjahr, vorläufiges Ergebnis; gleiche Grundlage wie die EÜR (Zufluss/Abfluss), keine BWA. Vorerfassung (Feld disclaimer)",
    scope: "read",
    request: { query: reportYearQuerySchema },
    response: apiDataResponseSchema(summarySchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Parameter ungültig.", 409: "NOT_ENABLED, FISCAL_YEAR_MISSING, FORM_YEAR_MISSING u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
