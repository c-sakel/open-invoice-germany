/** POST /api/v1/Accounting/PostingTask/{id}/dismiss — Aufgabe mit Begründung verwerfen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, dismissPostingTask } from "@/api/accounting-actions";
import { postingDismissalSchema } from "@/api/serializers/accounting-incoming";
import { clarifyDismissSchema } from "@/domain/accounting/clarify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await dismissPostingTask(ctx.orgId, ctx.params.id, ctx.body, ctx.actor));
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/PostingTask/{id}/dismiss",
    method: "POST",
    summary: "Blockierte Aufgabe mit Begründung (10 bis 500 Zeichen) verwerfen; es wird nichts gebucht. Idempotency-Key ist Pflicht",
    scope: "write",
    request: { body: clarifyDismissSchema },
    response: apiDataResponseSchema(postingDismissalSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Fachliche Ablehnung mit festem Text, Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
