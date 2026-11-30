/** POST /api/v1/IncomingInvoice/{id}/booking/reverse — Belegbuchung per Gegenbuchung stornieren. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, reverseBooking } from "@/api/accounting-actions";
import { journalReversalSchema } from "@/api/serializers/accounting-incoming";
import { reverseReasonSchema } from "@/schemas/accounting-incoming";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await reverseBooking(ctx.orgId, ctx.params.id, ctx.body, ctx.actor));
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/IncomingInvoice/{id}/booking/reverse",
    method: "POST",
    summary: "Belegbuchung per Gegenbuchung stornieren (Begründung 10 bis 500 Zeichen). Mit aktiven Zahlungen nicht möglich (PAYMENTS_EXIST). Idempotency-Key ist Pflicht",
    scope: "write",
    request: { body: reverseReasonSchema },
    response: apiDataResponseSchema(journalReversalSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Fachliche Ablehnung mit festem Text, Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
