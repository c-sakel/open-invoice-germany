/** GET /api/v1/Accounting/Depreciation/preview — Vorschau des AfA-Jahreslaufs mit Prüfsumme (previewHash). */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readDepreciationPreview } from "@/api/accounting-report-actions";
import { depreciationPreviewSchema } from "@/api/serializers/accounting-report";
import { depreciationPreviewQuerySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readDepreciationPreview(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/Depreciation/preview",
    method: "GET",
    summary: "Vorschau des Abschreibungslaufs eines Jahres (year): je Anlagegut Betrag, Konten und Buchungstag 31.12., Summe, Buchungszeilen auf Anlagekonten ohne Anlagegut (Kandidaten), Blocker (z. B. Vorjahr fehlt, Dezember geschlossen) und der Hash der Vorschau (previewHash). Der Lauf (POST Depreciation/run) braucht genau diesen Hash. Nur lesend",
    scope: "read",
    request: { query: depreciationPreviewQuerySchema },
    response: apiDataResponseSchema(depreciationPreviewSchema),
    errors: [400, 401, 403, 409, 429],
    errorNotes: { 400: "Parameter ungültig.", 409: "NOT_ENABLED, FISCAL_YEAR_MISSING u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
