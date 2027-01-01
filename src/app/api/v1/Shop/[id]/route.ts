/** GET /api/v1/Shop/{id} — ein Onlineshop mit Protokoll der letzten Abrufe und Gebühren laut Shop. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readShopDetail, shopDetailSchema } from "@/api/serializers/shop";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => apiData(await readShopDetail(ctx.orgId, ctx.params.id)), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Shop/{id}",
    method: "GET",
    summary: "Onlineshop mit den letzten Abrufen und den Gebühren der Zahlungsdienste laut Shop",
    scope: "read",
    response: apiDataResponseSchema(shopDetailSchema),
    errors: [401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
