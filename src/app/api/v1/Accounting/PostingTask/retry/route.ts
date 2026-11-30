/** POST /api/v1/Accounting/PostingTask/retry — blockierte Aufgaben erneut versuchen (nach Ids oder nach Grundcode). */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, retryPostingTasks } from "@/api/accounting-actions";
import { postingRetrySchema } from "@/api/serializers/accounting-incoming";
import { clarifyRetrySchema } from "@/domain/accounting/clarify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<Record<string, string>>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await retryPostingTasks(ctx.orgId, ctx.body, ctx.actor));
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/PostingTask/retry",
    method: "POST",
    summary: "Blockierte Buchungsaufgaben erneut versuchen: entweder ids (bis 200) oder reason (Grundcode). Idempotency-Key ist Pflicht",
    scope: "write",
    request: { body: clarifyRetrySchema },
    response: apiDataResponseSchema(postingRetrySchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Fachliche Ablehnung mit festem Text, Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
