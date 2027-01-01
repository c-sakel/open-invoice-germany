/** GET /api/v1/TimeEntry/timer: die laufende Uhr einer Person, sonst null. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeTimer, timerSchema } from "@/api/serializers/time-entry";
import { runningTimer } from "@/domain/time/entries";
import { personForApi } from "@/domain/time/people";
import { timerPersonSchema } from "@/schemas/time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const { searchParams } = new URL(req.url);
  const person = await personForApi(ctx.orgId, timerPersonSchema.parse(Object.fromEntries(searchParams)).person);
  const timer = await runningTimer(ctx.orgId, person);
  return apiData(timer && serializeTimer(timer, person));
}, { scope: "read" });

export const spec = {
  timer: {
    path: "/api/v1/TimeEntry/timer",
    method: "GET",
    summary: "Laufende Uhr abrufen (null = keine läuft)",
    scope: "read",
    request: { query: timerPersonSchema },
    response: apiDataResponseSchema(timerSchema.nullable()),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
