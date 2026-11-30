/** GET /api/v1/Accounting/Report/Euer — Einnahmenüberschussrechnung eines Jahres (year, optional formYear), Vorerfassung. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readEuer } from "@/api/accounting-report-actions";
import { euerReportSchema } from "@/api/serializers/accounting-report";
import { reportYearQuerySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readEuer(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/Report/Euer",
    method: "GET",
    summary: "Einnahmenüberschussrechnung eines Berichtsjahres (year 2000 bis 2999, optional formYear für ein anderes Formularjahr): Zeilen nach Vordruck mit Aufriss, Summen, Klärposten, Hinweise, vollständig-Kennzeichen, kanonische Werte und valuesSha256. Vorerfassung, verbindlich ist die Buchführung der Kanzlei (Feld disclaimer); bei unvollständigem Geschäftsjahr mit Warnkopf",
    scope: "read",
    request: { query: reportYearQuerySchema },
    response: apiDataResponseSchema(euerReportSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Parameter ungültig.", 409: "NOT_ENABLED, NOT_SET_UP, FISCAL_YEAR_MISSING (Geschäftsjahr fehlt), FORM_YEAR_MISSING (keine Formulartabelle für das Formularjahr) u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
