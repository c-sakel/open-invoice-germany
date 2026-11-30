/** GET /api/v1/Accounting/AssetRegister — Anlagenspiegel eines Jahres mit Werten für die Anlage AVEÜR, Vorerfassung. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readAssetRegister } from "@/api/accounting-report-actions";
import { assetRegisterSchema } from "@/api/serializers/accounting-report";
import { reportYearQuerySchema } from "@/schemas/accounting-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readAssetRegister(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/AssetRegister",
    method: "GET",
    summary: "Anlagenverzeichnis eines Jahres (year, optional formYear): je Anlagegut Anschaffung, Zugang, AfA, Abgang, Buchwert zum Jahresanfang und -ende, Summen je Gruppe, Sammelposten, Verzeichnis geringwertiger Wirtschaftsgüter und die Werte der Anlage AVEÜR (null ohne Formulartabelle). Vorerfassung (Feld disclaimer)",
    scope: "read",
    request: { query: reportYearQuerySchema },
    response: apiDataResponseSchema(assetRegisterSchema),
    errors: [400, 401, 403, 409, 429],
    errorNotes: { 400: "Parameter ungültig.", 409: "NOT_ENABLED (Buchhaltung nicht eingeschaltet)." },
  },
} satisfies Record<string, RouteSpec>;
