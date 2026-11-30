/** GET /api/v1/Accounting/Report/SpecialPrepayment — Sondervorauszahlung (1/11) eines Jahres (year, optional formYear), Vorerfassung. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readSpecialPrepayment } from "@/api/accounting-report-actions";
import { specialPrepaymentSchema } from "@/api/serializers/accounting-report";
import { reportYearQuerySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readSpecialPrepayment(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/Report/SpecialPrepayment",
    method: "GET",
    summary: "Sondervorauszahlung zur Dauerfristverlängerung eines Jahres (year, optional formYear für die Vorjahreswerte): ob sie anzumelden ist, festgesetzter Wert, Vorschlag aus dem Vorjahr (ein Elftel von Zeile 8), Fälligkeit, Anrechnung in der Dezember-Voranmeldung, kanonische Werte und valuesSha256. Vorerfassung (Feld disclaimer); Voranmeldungszeitraum und Wert pflegt nur die Oberfläche",
    scope: "read",
    request: { query: reportYearQuerySchema },
    response: apiDataResponseSchema(specialPrepaymentSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Parameter ungültig.", 409: "NOT_ENABLED, FISCAL_YEAR_MISSING, FORM_YEAR_MISSING u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
