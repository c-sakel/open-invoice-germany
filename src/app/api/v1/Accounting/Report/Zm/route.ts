/** GET /api/v1/Accounting/Report/Zm — Zusammenfassende Meldung eines Zeitraums (year, period), Vorerfassung. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readZm } from "@/api/accounting-report-actions";
import { zmReportSchema } from "@/api/serializers/accounting-report";
import { zmQuerySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readZm(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/Report/Zm",
    method: "GET",
    summary: "Zusammenfassende Meldung (year, period: Monat 01 bis 12 oder Quartal Q1 bis Q4 passend zum Meldezeitraum): Zeilen je USt-IdNr. und Art (L, S) in vollen Euro mit Rundungshinweis, Klärposten, Monatsmeldungs-Warnung, Hinweise, kanonische Werte und valuesSha256. Vorerfassung (Feld disclaimer); den Meldezeitraum legt nur die Oberfläche fest",
    scope: "read",
    request: { query: zmQuerySchema },
    response: apiDataResponseSchema(zmReportSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Parameter ungültig oder Zeitraum passt nicht zum Meldezeitraum (VALIDATION).", 409: "NOT_ENABLED, ZM_PERIOD_MISSING (Meldezeitraum nicht festgelegt) u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
