/** POST /api/v1/Accounting/PostingTask/{id}/resolve — Aufgabe von Hand buchen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, resolvePostingTask } from "@/api/accounting-actions";
import { postingResolutionSchema } from "@/api/serializers/accounting-incoming";
import { clarifyResolveSchema } from "@/domain/accounting/clarify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await resolvePostingTask(ctx.orgId, ctx.params.id, ctx.body, ctx.actor));
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/PostingTask/{id}/resolve",
    method: "POST",
    summary: "Blockierte Aufgabe von Hand buchen: reason (10 bis 500 Zeichen), lines (mindestens 2, Soll gleich Haben), optional date und text. Idempotency-Key ist Pflicht",
    scope: "write",
    request: { body: clarifyResolveSchema },
    response: apiDataResponseSchema(postingResolutionSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Fachliche Ablehnung mit festem Text, Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
