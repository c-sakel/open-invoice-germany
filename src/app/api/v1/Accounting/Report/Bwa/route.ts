/** GET /api/v1/Accounting/Report/Bwa — BWA aus dem Journal für Monat, Quartal oder Jahr. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readBwa } from "@/api/accounting-report-actions";
import { bwaSchema } from "@/api/serializers/accounting-report";
import { resultQuerySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readBwa(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/Report/Bwa",
    method: "GET",
    summary: "BWA (kurzfristige Erfolgsrechnung) eines Zeitraums (year, period Monat 01 bis 12, Quartal Q1 bis Q4 oder YEAR, ohne Angabe YEAR): Zeilen mit Betrag, Anteil an der Gesamtleistung, Vorjahr und Abweichung für den Zeitraum und seit Jahresbeginn, Konten je Zeile, Werte je Monat, Hinweise. Aus dem Journal nach Rechnungsdatum, anders als die EÜR. Vorerfassung (Feld disclaimer)",
    scope: "read",
    request: { query: resultQuerySchema },
    response: apiDataResponseSchema(bwaSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Parameter ungültig.", 409: "NOT_ENABLED, FISCAL_YEAR_MISSING u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
