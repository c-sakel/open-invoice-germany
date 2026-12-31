/** /api/v1/Task: eigene Aufgaben (Titel, Notiz, Termin, Wiederholung, hoechstens eine Verknuepfung). */
import { withApi } from "@/api/auth";
import { apiData, apiList } from "@/api/response";
import { apiDataResponseSchema, apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeTask, taskSchema } from "@/api/serializers/task";
import { listTasksApi, saveTask } from "@/domain/task/tasks";
import { taskInputSchema, taskListFilterSchema } from "@/schemas/task";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const { searchParams } = new URL(req.url);
  const result = await listTasksApi(ctx.orgId, Object.fromEntries(searchParams));
  return apiList(result.rows.map(serializeTask), result);
}, { scope: "read" });

export const POST = withApi(async (_req, ctx) => apiData(serializeTask(await saveTask(ctx.orgId, ctx.body, ctx.actor)), 201), { scope: "write" });

export const spec = {
  list: {
    path: "/api/v1/Task",
    method: "GET",
    summary: "Eigene Aufgaben auflisten (Standard: offene, dringendste zuerst)",
    scope: "read",
    request: { query: taskListFilterSchema },
    response: apiListResponseSchema(taskSchema),
    errors: [400, 401, 403, 429],
  },
  create: {
    path: "/api/v1/Task",
    method: "POST",
    summary: "Eigene Aufgabe anlegen",
    scope: "write",
    request: { body: taskInputSchema },
    response: apiDataResponseSchema(taskSchema),
    errors: [400, 401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
