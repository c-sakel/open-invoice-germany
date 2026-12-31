/** POST /api/v1/Task/{id}/reopen: erledigte Aufgabe wieder oeffnen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeTask, taskSchema } from "@/api/serializers/task";
import { getTask, reopenTask } from "@/domain/task/tasks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  await reopenTask(ctx.orgId, ctx.params.id);
  return apiData(serializeTask(await getTask(ctx.orgId, ctx.params.id)));
}, { scope: "write" });

export const spec = {
  reopen: {
    path: "/api/v1/Task/{id}/reopen",
    method: "POST",
    summary: "Erledigte Aufgabe wieder oeffnen (die unveraenderte naechste einer Wiederholung entfaellt)",
    scope: "write",
    response: apiDataResponseSchema(taskSchema),
    errors: [401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
