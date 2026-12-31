/**
 * GET /api/v1/Report/breakdown — Umsatz je Kunde und Artikel, Ausgaben je Lieferant und Kategorie mit Vorjahr. Rein lesend.
 */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { breakdownReportSchema } from "@/api/serializers/reporting";
import { breakdown, breakdownQuerySchema } from "@/domain/reporting/breakdown";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const query = breakdownQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  return apiData(await breakdown(ctx.orgId, query));
}, { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Report/breakdown",
    method: "GET",
    summary: "Umsätze und Ausgaben je Kunde, Artikel, Lieferant oder Kategorie mit Vorjahresvergleich",
    scope: "read",
    request: { query: breakdownQuerySchema },
    response: apiDataResponseSchema(breakdownReportSchema),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
