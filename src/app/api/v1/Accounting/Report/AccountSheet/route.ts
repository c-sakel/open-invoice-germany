/** GET /api/v1/Accounting/Report/AccountSheet — Kontenblatt eines Kontos mit laufendem Saldo. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readAccountSheet } from "@/api/accounting-report-actions";
import { accountSheetSchema } from "@/api/serializers/accounting-report";
import { accountSheetQuerySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readAccountSheet(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/Report/AccountSheet",
    method: "GET",
    summary: "Kontenblatt: Buchungen eines Kontos (account, year, optional period, offset, limit bis 1000, ohne Angabe 200) mit laufendem Saldo (Soll positiv), Anfangs- und Endstand, Gegenkonten und Beleg. Vorerfassung (Feld disclaimer)",
    scope: "read",
    request: { query: accountSheetQuerySchema },
    response: apiDataResponseSchema(accountSheetSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Parameter ungültig.", 409: "NOT_ENABLED, FISCAL_YEAR_MISSING, ACCOUNT_UNKNOWN u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
