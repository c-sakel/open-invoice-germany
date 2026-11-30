/** GET /api/v1/Accounting/Report/Deviation — Abweichung zwischen der letzten markierten Meldung und der Neuberechnung. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readDeviation } from "@/api/accounting-report-actions";
import { deviationSchema } from "@/api/serializers/accounting-report";
import { reportDeviationQuerySchema } from "@/schemas/accounting-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readDeviation(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/Report/Deviation",
    method: "GET",
    summary: "Abweichung zwischen der letzten als übermittelt markierten Meldung eines Zeitraums und der Neuberechnung (kind USTVA, ZM, EUER oder SVZ; year; periodKey: Monat 01 bis 12, Q1 bis Q4, YEAR bzw. SVZ; optional formYear): je Schlüssel alter und neuer Wert, Hinweis \"berichtigte Meldung nötig\" nur bei Abweichung im Vordruck (Centabweichungen ohne Wirkung werden gesondert gemeldet), Quell-Änderung. Vorerfassung (Feld disclaimer)",
    scope: "read",
    request: { query: reportDeviationQuerySchema },
    response: apiDataResponseSchema(deviationSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Parameter ungültig.", 409: "NOT_ENABLED, FISCAL_YEAR_MISSING, FORM_YEAR_MISSING u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
