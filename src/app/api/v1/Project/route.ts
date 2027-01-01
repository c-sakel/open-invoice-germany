/** /api/v1/Project: Projekte (Aufträge mit Anfang und Ende) mit Stunden, Umsatz, Kosten und Budget. */
import { withApi } from "@/api/auth";
import { apiData, apiList } from "@/api/response";
import { apiDataResponseSchema, apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { projectSchema, serializeProject } from "@/api/serializers/project";
import { projectFigures } from "@/domain/project/figures";
import { listProjects, saveProject } from "@/domain/project/manage";
import { projectInputSchema, projectListFilterSchema } from "@/schemas/project";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const { searchParams } = new URL(req.url);
  const result = await listProjects(ctx.orgId, Object.fromEntries(searchParams));
  const figures = await projectFigures(ctx.orgId, result.rows.map((r) => r.id));
  return apiList(result.rows.map((r) => serializeProject(r, figures.get(r.id)!, ctx.apiKey.rights)), result);
}, { scope: "read" });

export const POST = withApi(async (_req, ctx) => {
  const row = await saveProject(ctx.orgId, ctx.body, ctx.actor);
  return apiData(serializeProject(row, (await projectFigures(ctx.orgId, [row.id])).get(row.id)!, ctx.apiKey.rights), 201);
}, { scope: "write" });

export const spec = {
  list: {
    path: "/api/v1/Project",
    method: "GET",
    summary: "Projekte auflisten (aktive zuerst), mit Kennzahlen",
    scope: "read",
    request: { query: projectListFilterSchema },
    response: apiListResponseSchema(projectSchema),
    errors: [400, 401, 403, 429],
  },
  create: {
    path: "/api/v1/Project",
    method: "POST",
    summary: "Projekt anlegen",
    scope: "write",
    request: { body: projectInputSchema },
    response: apiDataResponseSchema(projectSchema),
    errors: [400, 401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
