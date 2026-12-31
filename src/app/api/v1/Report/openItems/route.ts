/**
 * GET /api/v1/Report/openItems — offene Posten je Kunde (`side=RECEIVABLE`) oder Lieferant (`PAYABLE`) am Stichtag, je Währung getrennt. Rein lesend.
 */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { openItemsReportSchema } from "@/api/serializers/reporting";
import { openItems, openItemsQuerySchema } from "@/domain/reporting/open-items";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const query = openItemsQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  return apiData(await openItems(ctx.orgId, query));
}, { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Report/openItems",
    method: "GET",
    summary: "Offene Posten je Kontakt mit Altersstufen am Stichtag",
    scope: "read",
    request: { query: openItemsQuerySchema },
    response: apiDataResponseSchema(openItemsReportSchema),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
