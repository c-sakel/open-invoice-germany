/** /api/v1/Project/{id}: ein Projekt lesen, ändern (weggelassen = unverändert, null leert) oder löschen (nur unbenutzt). */
import { z } from "zod";
import { withApi, type ApiContext } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { projectSchema, serializeProject } from "@/api/serializers/project";
import { projectFigures } from "@/domain/project/figures";
import { deleteProject, getProject, saveProject, type ProjectRow } from "@/domain/project/manage";
import { patchShape } from "@/schemas/partial-input";
import { projectInputSchema } from "@/schemas/project";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const answer = async ({ orgId, apiKey }: Pick<ApiContext, "orgId" | "apiKey">, row: ProjectRow) => apiData(serializeProject(row, (await projectFigures(orgId, [row.id])).get(row.id)!, apiKey.rights));

export const GET = withApi<{ id: string }>(async (_req, ctx) => answer(ctx, await getProject(ctx.orgId, ctx.params.id)), { scope: "read" });

export const PATCH = withApi<{ id: string }>(async (_req, ctx) => answer(ctx, await saveProject(ctx.orgId, ctx.body, ctx.actor, ctx.params.id)), { scope: "write" });

export const DELETE = withApi<{ id: string }>(async (_req, ctx) => {
  await deleteProject(ctx.orgId, ctx.params.id, ctx.actor);
  return apiData({ deleted: true });
}, { scope: "write" });

export const spec = {
  get: {
    path: "/api/v1/Project/{id}",
    method: "GET",
    summary: "Projekt mit Kennzahlen abrufen",
    scope: "read",
    response: apiDataResponseSchema(projectSchema),
    errors: [401, 403, 404, 429],
  },
  update: {
    path: "/api/v1/Project/{id}",
    method: "PATCH",
    summary: "Projekt ändern, pausieren oder abschließen",
    scope: "write",
    request: { body: z.object(patchShape(projectInputSchema)) },
    response: apiDataResponseSchema(projectSchema),
    errors: [400, 401, 403, 404, 409, 429],
  },
  remove: {
    path: "/api/v1/Project/{id}",
    method: "DELETE",
    summary: "Projekt löschen (nur unbenutzt, sonst mit status DONE abschließen)",
    scope: "write",
    response: apiDataResponseSchema(z.object({ deleted: z.boolean() })),
    errors: [401, 403, 404, 409, 429],
  },
} satisfies Record<string, RouteSpec>;
