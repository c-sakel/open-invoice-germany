/** POST /api/v1/Accounting/PostingTask/{id}/retry — eine blockierte Aufgabe erneut versuchen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, retryPostingTasks } from "@/api/accounting-actions";
import { postingRetrySchema } from "@/api/serializers/accounting-incoming";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await retryPostingTasks(ctx.orgId, { ids: [ctx.params.id] }, ctx.actor));
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/PostingTask/{id}/retry",
    method: "POST",
    summary: "Eine blockierte Buchungsaufgabe erneut versuchen. Idempotency-Key ist Pflicht",
    scope: "write",
    response: apiDataResponseSchema(postingRetrySchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Fachliche Ablehnung mit festem Text, Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
