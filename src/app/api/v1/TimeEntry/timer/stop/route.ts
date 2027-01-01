/** POST /api/v1/TimeEntry/timer/stop: Uhr anhalten und die Zeit eintragen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeTimeEntry, timeEntryResponseSchema } from "@/api/serializers/time-entry";
import { getTimeEntry, stopTimer } from "@/domain/time/entries";
import { personForApi } from "@/domain/time/people";
import { timerPersonSchema } from "@/schemas/time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi(async (_req, ctx) => {
  const { id } = await stopTimer(ctx.orgId, await personForApi(ctx.orgId, timerPersonSchema.parse(ctx.body ?? {}).person));
  return apiData(serializeTimeEntry((await getTimeEntry(ctx.orgId, id))!), 201);
}, { scope: "write" });

export const spec = {
  stop: {
    path: "/api/v1/TimeEntry/timer/stop",
    method: "POST",
    summary: "Uhr anhalten; antwortet mit der eingetragenen Zeit",
    scope: "write",
    request: { body: timerPersonSchema },
    response: apiDataResponseSchema(timeEntryResponseSchema),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
