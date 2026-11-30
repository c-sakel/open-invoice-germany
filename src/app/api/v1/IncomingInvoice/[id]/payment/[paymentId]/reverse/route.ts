/** POST /api/v1/IncomingInvoice/{id}/payment/{paymentId}/reverse — Zahlung per Gegenbuchung stornieren; die Zahlung muss zum Beleg und zur Firma gehören. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, reversePayment } from "@/api/accounting-actions";
import { journalReversalSchema } from "@/api/serializers/accounting-incoming";
import { reverseReasonSchema } from "@/schemas/accounting-incoming";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string; paymentId: string }>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await reversePayment(ctx.orgId, ctx.params.id, ctx.params.paymentId, ctx.body, ctx.actor));
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/IncomingInvoice/{id}/payment/{paymentId}/reverse",
    method: "POST",
    summary: "Zahlung per Gegenbuchung stornieren (Begründung 10 bis 500 Zeichen). Gehört die Zahlung nicht zum Beleg oder zur Firma: 404. Idempotency-Key ist Pflicht",
    scope: "write",
    request: { body: reverseReasonSchema },
    response: apiDataResponseSchema(journalReversalSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Fachliche Ablehnung mit festem Text, Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
