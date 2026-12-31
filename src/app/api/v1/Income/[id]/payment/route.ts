/** POST /api/v1/Income/{id}/payment — Zahlungseingang erfassen. */
import { withApi } from "@/api/auth";
import { requireIdempotencyKey } from "@/api/idempotency";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { withIncomeErrors } from "@/api/income-errors";
import { INCOME_IDEMPOTENCY_REQUIRED, incomeResponse } from "@/api/income-actions";
import { incomeDetailSchema } from "@/api/serializers/income";
import { recordIncomePayment } from "@/domain/income/payment";
import { incomePaymentSchema } from "@/schemas/income";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>((_req, ctx) =>
  withIncomeErrors(async () => {
    requireIdempotencyKey(ctx.idempotencyKey, INCOME_IDEMPOTENCY_REQUIRED);
    await recordIncomePayment(ctx.orgId, ctx.params.id, ctx.body, ctx.actor);
    return incomeResponse(ctx.orgId, ctx.params.id);
  }),
{ scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Income/{id}/payment",
    method: "POST",
    summary: "Zahlungseingang erfassen (Betrag, Skonto, Zahltag JJJJ-MM-TT). Idempotency-Key ist Pflicht; das Feld idempotencyKey macht die Zahlung zusätzlich je Einnahme wiederholbar",
    scope: "write",
    request: { body: incomePaymentSchema },
    response: apiDataResponseSchema(incomeDetailSchema),
    errors: [400, 401, 403, 404, 409, 422, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "NOT_CONFIRMED, OVERPAYMENT, CORRECTION_HAS_NO_PAYMENTS oder IDEMPOTENCY_CONFLICT; Code in error.reason.", 422: "PAYMENT_DATE_INVALID oder SKONTO_NOT_ALLOWED." },
  },
} satisfies Record<string, RouteSpec>;
