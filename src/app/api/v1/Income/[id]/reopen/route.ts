/** POST /api/v1/Income/{id}/reopen — Buchung aufheben: Storno im Journal, danach wieder Entwurf. */
import { withApi } from "@/api/auth";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { withIncomeErrors } from "@/api/income-errors";
import { incomeResponse } from "@/api/income-actions";
import { incomeDetailSchema } from "@/api/serializers/income";
import { reopenIncome } from "@/domain/income/save";
import { incomeReasonSchema } from "@/schemas/income";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>((_req, ctx) =>
  withIncomeErrors(async () => {
    await reopenIncome(ctx.orgId, ctx.params.id, ctx.body, ctx.actor);
    return incomeResponse(ctx.orgId, ctx.params.id);
  }),
{ scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Income/{id}/reopen",
    method: "POST",
    summary: "Buchung aufheben (Storno im Journal), danach ist die Einnahme wieder ein Entwurf. Nur ohne Zahlungen und Korrekturen. Begründung 10 bis 300 Zeichen",
    scope: "write",
    request: { body: incomeReasonSchema },
    response: apiDataResponseSchema(incomeDetailSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 409: "NOT_CONFIRMED, PAYMENTS_EXIST, CORRECTIONS_EXIST oder Periode geschlossen; Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
