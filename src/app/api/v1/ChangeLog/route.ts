/**
 * GET /api/v1/ChangeLog: das Änderungsprotokoll, neueste zuerst, mit altem und neuem Wert. Nur lesen: Einträge entstehen allein
 * durch die Änderung selbst und lassen sich über keinen Weg ändern oder löschen.
 */
import { withApi } from "@/api/auth";
import { apiList } from "@/api/response";
import { changeLogSchema, serializeChangeLog } from "@/api/serializers/change-log";
import { apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { listChangeLog } from "@/domain/changelog-view/list";
import { changeLogFilterSchema } from "@/schemas/changelog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const { searchParams } = new URL(req.url);
  const result = await listChangeLog(ctx.orgId, Object.fromEntries(searchParams));
  return apiList(result.rows.map(serializeChangeLog), result);
}, { scope: "admin" });

export const spec = {
  list: {
    path: "/api/v1/ChangeLog",
    method: "GET",
    summary: "Änderungsprotokoll auflisten (Filter: q, area, kind, entity, entityId, actor, from/to)",
    scope: "admin",
    request: { query: changeLogFilterSchema },
    response: apiListResponseSchema(changeLogSchema),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
