/** GET /api/v1/ShopOrder/{id} — eine Bestellung mit Stand, Beleg und Erstattungen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeShopOrder, shopOrderSchema } from "@/api/serializers/shop";
import { getShopOrder } from "@/domain/shop/read";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => apiData(serializeShopOrder(await getShopOrder(ctx.orgId, ctx.params.id))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/ShopOrder/{id}",
    method: "GET",
    summary: "Bestellung aus einem Onlineshop mit Stand, Rechnung oder Einnahme und Erstattungen",
    scope: "read",
    response: apiDataResponseSchema(shopOrderSchema),
    errors: [401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
