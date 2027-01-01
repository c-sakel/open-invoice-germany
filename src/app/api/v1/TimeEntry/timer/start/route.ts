/** POST /api/v1/TimeEntry/timer/start: Uhr starten. Je Person läuft höchstens eine; sie erscheint auch oben im Programm. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeTimer, timerSchema } from "@/api/serializers/time-entry";
import { runningTimer, startTimer } from "@/domain/time/entries";
import { personForApi } from "@/domain/time/people";
import { timerPersonSchema, timerStartSchema } from "@/schemas/time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi(async (_req, ctx) => {
  const input = timerStartSchema.parse(ctx.body);
  const person = await personForApi(ctx.orgId, timerPersonSchema.parse(ctx.body).person);
  await startTimer(ctx.orgId, input, person);
  return apiData(serializeTimer((await runningTimer(ctx.orgId, person))!, person), 201);
}, { scope: "write" });

export const spec = {
  start: {
    path: "/api/v1/TimeEntry/timer/start",
    method: "POST",
    summary: "Uhr starten (Kunde oder Projekt; je Person läuft höchstens eine)",
    scope: "write",
    request: { body: timerStartSchema.safeExtend(timerPersonSchema.shape) },
    response: apiDataResponseSchema(timerSchema),
    errors: [400, 401, 403, 404, 409, 429],
  },
} satisfies Record<string, RouteSpec>;
