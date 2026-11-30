/** GET /api/v1/Accounting/Report/VatReturn — Umsatzsteuer-Voranmeldung eines Zeitraums (year, period, optional formYear), Vorerfassung. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readVatReturn } from "@/api/accounting-report-actions";
import { vatReturnSchema } from "@/api/serializers/accounting-report";
import { vatPeriodQuerySchema } from "@/schemas/accounting-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readVatReturn(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/Report/VatReturn",
    method: "GET",
    summary: "Umsatzsteuer-Voranmeldung (year, period: Monat 01 bis 12 oder Quartal Q1 bis Q4 passend zum Voranmeldungszeitraum des Jahres, optional formYear): Summen je Kennzahl, Vordruckzeilen, Fälligkeit mit Dauerfristverlängerung, Klärposten, Hinweise, kanonische Werte und valuesSha256. Vorerfassung (Feld disclaimer); die Meldung wird nur in der Oberfläche als übermittelt markiert",
    scope: "read",
    request: { query: vatPeriodQuerySchema },
    response: apiDataResponseSchema(vatReturnSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Parameter ungültig oder Zeitraum passt nicht zum Voranmeldungszeitraum (VALIDATION).", 409: "NOT_ENABLED, FISCAL_YEAR_MISSING, FORM_YEAR_MISSING u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
