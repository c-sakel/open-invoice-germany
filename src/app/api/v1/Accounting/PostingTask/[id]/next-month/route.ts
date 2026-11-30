/** POST /api/v1/Accounting/PostingTask/{id}/next-month — im nächsten offenen Monat buchen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, bookTaskNextMonth } from "@/api/accounting-actions";
import { postingNextMonthSchema } from "@/api/serializers/accounting-incoming";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await bookTaskNextMonth(ctx.orgId, ctx.params.id, ctx.actor));
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/PostingTask/{id}/next-month",
    method: "POST",
    summary: "Aufgabe mit geschlossener Periode im nächsten offenen Monat buchen lassen. Idempotency-Key ist Pflicht",
    scope: "write",
    response: apiDataResponseSchema(postingNextMonthSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Fachliche Ablehnung mit festem Text, Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
