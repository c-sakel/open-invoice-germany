/** /api/v1/Task/{id}: eine Aufgabe lesen, aendern (weggelassen = unveraendert, null leert), loeschen. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeTask, taskSchema } from "@/api/serializers/task";
import { deleteTask, getTask, saveTask } from "@/domain/task/tasks";
import { patchShape } from "@/schemas/partial-input";
import { taskInputSchema } from "@/schemas/task";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => apiData(serializeTask(await getTask(ctx.orgId, ctx.params.id))), { scope: "read" });

export const PATCH = withApi<{ id: string }>(async (_req, ctx) => apiData(serializeTask(await saveTask(ctx.orgId, ctx.body, ctx.actor, ctx.params.id))), { scope: "write" });

export const DELETE = withApi<{ id: string }>(async (_req, ctx) => {
  await deleteTask(ctx.orgId, ctx.params.id);
  return apiData({ deleted: true });
}, { scope: "write" });

export const spec = {
  get: {
    path: "/api/v1/Task/{id}",
    method: "GET",
    summary: "Eigene Aufgabe abrufen",
    scope: "read",
    response: apiDataResponseSchema(taskSchema),
    errors: [401, 403, 404, 429],
  },
  update: {
    path: "/api/v1/Task/{id}",
    method: "PATCH",
    summary: "Eigene Aufgabe aendern",
    scope: "write",
    request: { body: z.object(patchShape(taskInputSchema)) },
    response: apiDataResponseSchema(taskSchema),
    errors: [400, 401, 403, 404, 429],
  },
  remove: {
    path: "/api/v1/Task/{id}",
    method: "DELETE",
    summary: "Eigene Aufgabe loeschen (eine Wiederholung endet damit)",
    scope: "write",
    response: apiDataResponseSchema(z.object({ deleted: z.boolean() })),
    errors: [401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
