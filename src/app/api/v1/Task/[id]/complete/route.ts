/** POST /api/v1/Task/{id}/complete: Aufgabe erledigen; bei einer Wiederholung entsteht die naechste. Schon erledigt = unveraendert. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeTask, taskSchema } from "@/api/serializers/task";
import { completeTask, getTask } from "@/domain/task/tasks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  await completeTask(ctx.orgId, ctx.params.id, ctx.actor);
  return apiData(serializeTask(await getTask(ctx.orgId, ctx.params.id)));
}, { scope: "write" });

export const spec = {
  complete: {
    path: "/api/v1/Task/{id}/complete",
    method: "POST",
    summary: "Eigene Aufgabe erledigen (bei Wiederholung entsteht die naechste)",
    scope: "write",
    response: apiDataResponseSchema(taskSchema),
    errors: [401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
