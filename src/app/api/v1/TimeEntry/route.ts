/** /api/v1/TimeEntry: erfasste Zeiten je Kunde und Projekt. Keine Arbeitszeiterfassung nach dem Arbeitszeitgesetz. */
import { withApi } from "@/api/auth";
import { apiData, apiList } from "@/api/response";
import { apiDataResponseSchema, apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeTimeEntry, timeEntryResponseSchema } from "@/api/serializers/time-entry";
import { getTimeEntry, listTimes, saveTimeEntry } from "@/domain/time/entries";
import { personForApi } from "@/domain/time/people";
import { timeEntrySchema, timeListFilterSchema } from "@/schemas/time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const { searchParams } = new URL(req.url);
  const { limit, offset, ...filter } = timeListFilterSchema.parse(Object.fromEntries(searchParams));
  const { rows, total } = await listTimes(ctx.orgId, filter, { take: limit, skip: offset });
  return apiList(rows.map(serializeTimeEntry), { total, limit, offset });
}, { scope: "read" });

export const POST = withApi(async (_req, ctx) => {
  const input = timeEntrySchema.parse(ctx.body);
  const id = await saveTimeEntry(ctx.orgId, { ...input, person: undefined }, await personForApi(ctx.orgId, input.person));
  return apiData(serializeTimeEntry((await getTimeEntry(ctx.orgId, id))!), 201);
}, { scope: "write" });

export const spec = {
  list: {
    path: "/api/v1/TimeEntry",
    method: "GET",
    summary: "Zeiten auflisten (neueste zuerst)",
    scope: "read",
    request: { query: timeListFilterSchema },
    response: apiListResponseSchema(timeEntryResponseSchema),
    errors: [400, 401, 403, 429],
  },
  create: {
    path: "/api/v1/TimeEntry",
    method: "POST",
    summary: "Zeit eintragen (Kunde oder Projekt; Dauer oder Start und Ende)",
    scope: "write",
    request: { body: timeEntrySchema },
    response: apiDataResponseSchema(timeEntryResponseSchema),
    errors: [400, 401, 403, 404, 409, 429],
  },
} satisfies Record<string, RouteSpec>;
