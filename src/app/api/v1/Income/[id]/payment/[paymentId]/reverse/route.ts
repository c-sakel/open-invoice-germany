/** POST /api/v1/Income/{id}/payment/{paymentId}/reverse — Zahlung zurücknehmen (Gegenzeile; aus dem Bankabgleich wird der Umsatz wieder offen). */
import { withApi } from "@/api/auth";
import { requireIdempotencyKey } from "@/api/idempotency";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { withIncomeErrors } from "@/api/income-errors";
import { INCOME_IDEMPOTENCY_REQUIRED, incomeResponse } from "@/api/income-actions";
import { incomeDetailSchema } from "@/api/serializers/income";
import { takeBackIncomePayment } from "@/domain/income/bank";
import { incomeReasonSchema } from "@/schemas/income";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string; paymentId: string }>((_req, ctx) =>
  withIncomeErrors(async () => {
    requireIdempotencyKey(ctx.idempotencyKey, INCOME_IDEMPOTENCY_REQUIRED);
    await takeBackIncomePayment(ctx.orgId, ctx.params.id, ctx.params.paymentId, ctx.body, ctx.actor);
    return incomeResponse(ctx.orgId, ctx.params.id);
  }),
{ scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Income/{id}/payment/{paymentId}/reverse",
    method: "POST",
    summary: "Zahlung zurücknehmen (Gegenzeile, Begründung 10 bis 300 Zeichen). Kam sie aus dem Bankabgleich, wird der Bankumsatz wieder offen. Idempotency-Key ist Pflicht",
    scope: "write",
    request: { body: incomeReasonSchema },
    response: apiDataResponseSchema(incomeDetailSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "PAYMENT_REVERSED oder Periode geschlossen; Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
