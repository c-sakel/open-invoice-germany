/** POST /api/v1/Income/{id}/discard — Entwurf verwerfen oder zurückholen. */
import { withApi } from "@/api/auth";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { withIncomeErrors } from "@/api/income-errors";
import { incomeResponse } from "@/api/income-actions";
import { incomeDetailSchema } from "@/api/serializers/income";
import { setIncomeDiscarded } from "@/domain/income/save";
import { incomeDiscardSchema } from "@/schemas/income";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>((_req, ctx) =>
  withIncomeErrors(async () => {
    await setIncomeDiscarded(ctx.orgId, ctx.params.id, incomeDiscardSchema.parse(ctx.body).discarded, ctx.actor);
    return incomeResponse(ctx.orgId, ctx.params.id);
  }),
{ scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Income/{id}/discard",
    method: "POST",
    summary: "Entwurf verwerfen (discarded=true) oder zurückholen (discarded=false). Die Datei bleibt gespeichert",
    scope: "write",
    request: { body: incomeDiscardSchema },
    response: apiDataResponseSchema(incomeDetailSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 409: "STATUS_LOCKED (schon gebucht) oder STATUS_CONFLICT; Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
