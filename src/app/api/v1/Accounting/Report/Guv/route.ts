/** GET /api/v1/Accounting/Report/Guv — Gewinn- und Verlustrechnung (Entwurf) für Monat, Quartal oder Jahr. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readGuv } from "@/api/accounting-report-actions";
import { guvSchema } from "@/api/serializers/accounting-report";
import { resultQuerySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readGuv(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/Report/Guv",
    method: "GET",
    summary: "Gewinn- und Verlustrechnung nach dem Gesamtkostenverfahren (§ 275 Abs. 2 HGB) für year und period (Monat, Quartal oder YEAR, ohne Angabe YEAR): Posten mit Vorjahr und Konten, Erträge positiv, Aufwendungen negativ. Entwurf für die Kanzlei, kein Jahresabschluss. Vorerfassung (Feld disclaimer)",
    scope: "read",
    request: { query: resultQuerySchema },
    response: apiDataResponseSchema(guvSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Parameter ungültig.", 409: "NOT_ENABLED, FISCAL_YEAR_MISSING u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
