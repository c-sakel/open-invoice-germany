/** GET /api/v1/CostCenter — alle Kostenstellen (angelegt und gepflegt wird in den Einstellungen). */
import { withApi } from "@/api/auth";
import { apiList } from "@/api/response";
import { apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { costCenterSchema, serializeCostCenter } from "@/api/serializers/cost-center";
import { listCostCenters } from "@/domain/cost-center/manage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (_req, ctx) => {
  const rows = await listCostCenters(ctx.orgId);
  return apiList(rows.map(serializeCostCenter), { total: rows.length, limit: rows.length, offset: 0 });
}, { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/CostCenter",
    method: "GET",
    summary: "Kostenstellen auflisten (Ids für costCenterId an Rechnung, Eingangsrechnung und Einnahme)",
    scope: "read",
    response: apiListResponseSchema(costCenterSchema),
    errors: [401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
