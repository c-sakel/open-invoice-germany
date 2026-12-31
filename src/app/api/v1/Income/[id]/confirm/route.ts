/** POST /api/v1/Income/{id}/confirm — Entwurf prüfen und buchen. */
import { withApi } from "@/api/auth";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { withIncomeErrors } from "@/api/income-errors";
import { incomeResponse } from "@/api/income-actions";
import { incomeDetailSchema } from "@/api/serializers/income";
import { confirmIncome } from "@/domain/income/save";
import { incomeConfirmSchema } from "@/schemas/income";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>((_req, ctx) =>
  withIncomeErrors(async () => {
    await confirmIncome(ctx.orgId, ctx.params.id, ctx.body ?? {}, ctx.actor);
    return incomeResponse(ctx.orgId, ctx.params.id);
  }),
{ scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Income/{id}/confirm",
    method: "POST",
    summary: "Entwurf prüfen und buchen. Ohne Buchhaltung wird die Einnahme gemerkt und beim späteren Aufbau gebucht",
    scope: "write",
    request: { body: incomeConfirmSchema },
    response: apiDataResponseSchema(incomeDetailSchema),
    errors: [400, 401, 403, 404, 409, 422, 429],
    errorNotes: { 409: "DUPLICATE_OWN_INVOICE (gibt es als eigene Rechnung, nie buchbar), DUPLICATE_UNCONFIRMED (mit acknowledgeDuplicate bestätigen), STATUS_LOCKED, CORRECTION_TOO_HIGH; Code in error.reason.", 422: "Fehlende oder unpassende Angaben, z. B. FIELD_MISSING, TAX_MISMATCH, VAT_ID_MISSING; Feld in error.details.field." },
  },
} satisfies Record<string, RouteSpec>;
