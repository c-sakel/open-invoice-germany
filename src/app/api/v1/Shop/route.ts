/** GET /api/v1/Shop — verbundene Onlineshops (verbunden und eingestellt wird nur in der Oberfläche). */
import { withApi } from "@/api/auth";
import { apiList } from "@/api/response";
import { apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeShop, shopSchema } from "@/api/serializers/shop";
import { listShops } from "@/domain/shop/read";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (_req, ctx) => {
  const rows = await listShops(ctx.orgId);
  return apiList(rows.map(serializeShop), { total: rows.length, limit: rows.length, offset: 0 });
}, { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/Shop",
    method: "GET",
    summary: "Verbundene Onlineshops mit Einstellungen und Stand des letzten Abrufs (nie Zugangsdaten)",
    scope: "read",
    response: apiListResponseSchema(shopSchema),
    errors: [401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
