/** GET /api/v1/ShopOrder — Bestellungen aus Onlineshops mit Stand und Beleg. */
import { withApi } from "@/api/auth";
import { apiList } from "@/api/response";
import { apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeShopOrder, shopOrderSchema } from "@/api/serializers/shop";
import { listShopOrders, shopOrderQuerySchema } from "@/domain/shop/read";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const r = await listShopOrders(ctx.orgId, shopOrderQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams)));
  return apiList(r.rows.map(serializeShopOrder), { total: r.total, limit: r.limit, offset: r.offset });
}, { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/ShopOrder",
    method: "GET",
    summary: "Bestellungen aus Onlineshops auflisten, neueste zuerst; status=review zeigt, was auf eine Entscheidung wartet",
    scope: "read",
    request: { query: shopOrderQuerySchema },
    response: apiListResponseSchema(shopOrderSchema),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
