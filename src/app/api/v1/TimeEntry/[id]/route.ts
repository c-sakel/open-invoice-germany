/** /api/v1/TimeEntry/{id}: eine Zeit lesen, ändern oder löschen; ändern und löschen nur, solange sie auf keiner Rechnung steht. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeTimeEntry, timeEntryResponseSchema } from "@/api/serializers/time-entry";
import { deleteTimeEntry, getTimeEntry, patchTimeEntry } from "@/domain/time/entries";
import { NotFoundError } from "@/domain/errors";
import { timeEntryPatchSchema } from "@/schemas/time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function answer(orgId: string, id: string) {
  const row = await getTimeEntry(orgId, id);
  if (!row) throw new NotFoundError("Eintrag nicht gefunden.");
  return apiData(serializeTimeEntry(row));
}

export const GET = withApi<{ id: string }>(async (_req, ctx) => answer(ctx.orgId, ctx.params.id), { scope: "read" });

export const PATCH = withApi<{ id: string }>(async (_req, ctx) => {
  await patchTimeEntry(ctx.orgId, ctx.params.id, timeEntryPatchSchema.parse(ctx.body), ctx.actor);
  return answer(ctx.orgId, ctx.params.id);
}, { scope: "write" });

export const DELETE = withApi<{ id: string }>(async (_req, ctx) => {
  await deleteTimeEntry(ctx.orgId, ctx.params.id, ctx.actor);
  return apiData({ deleted: true });
}, { scope: "write" });

export const spec = {
  get: {
    path: "/api/v1/TimeEntry/{id}",
    method: "GET",
    summary: "Zeit abrufen",
    scope: "read",
    response: apiDataResponseSchema(timeEntryResponseSchema),
    errors: [401, 403, 404, 429],
  },
  update: {
    path: "/api/v1/TimeEntry/{id}",
    method: "PATCH",
    summary: "Zeit ändern (nur solange sie auf keiner Rechnung steht)",
    scope: "write",
    request: { body: timeEntryPatchSchema },
    response: apiDataResponseSchema(timeEntryResponseSchema),
    errors: [400, 401, 403, 404, 409, 429],
  },
  remove: {
    path: "/api/v1/TimeEntry/{id}",
    method: "DELETE",
    summary: "Zeit löschen (nur solange sie auf keiner Rechnung steht)",
    scope: "write",
    response: apiDataResponseSchema(z.object({ deleted: z.boolean() })),
    errors: [400, 401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
