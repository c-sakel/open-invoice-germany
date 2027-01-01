/** /api/v1/Income/{id} — Einnahme lesen (GET) und Entwurf vollstaendig ersetzen (PUT). */
import { withApi } from "@/api/auth";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { withIncomeErrors } from "@/api/income-errors";
import { incomeResponse } from "@/api/income-actions";
import { incomeDetailSchema } from "@/api/serializers/income";
import { updateIncome } from "@/domain/income/save";
import { incomeSaveSchema } from "@/schemas/income";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => incomeResponse(ctx.orgId, ctx.params.id), { scope: "read" });

export const PUT = withApi<{ id: string }>((_req, ctx) =>
  withIncomeErrors(async () => {
    await updateIncome(ctx.orgId, ctx.params.id, ctx.body, ctx.actor);
    return incomeResponse(ctx.orgId, ctx.params.id);
  }),
{ scope: "write" });

export const spec = {
  get: {
    path: "/api/v1/Income/{id}",
    method: "GET",
    summary: "Einnahme mit Beträgen, Zahlungen, offenem Betrag und möglichen Dubletten abrufen",
    scope: "read",
    response: apiDataResponseSchema(incomeDetailSchema),
    errors: [401, 403, 404, 429],
  },
  put: {
    path: "/api/v1/Income/{id}",
    method: "PUT",
    summary: "Entwurf ersetzen (alle Angaben; fehlende Felder werden geleert, nur `costCenterId` bleibt ohne Angabe unverändert). Gebuchte Einnahmen erst mit reopen öffnen",
    scope: "write",
    request: { body: incomeSaveSchema },
    response: apiDataResponseSchema(incomeDetailSchema),
    errors: [400, 401, 403, 404, 409, 422, 429],
    errorNotes: { 409: "STATUS_LOCKED: schon gebucht.", 422: "CUSTOMER_NOT_FOUND, SCHEME_NOT_ALLOWED u. a.; Code in error.reason, Feld in error.details.field." },
  },
} satisfies Record<string, RouteSpec>;
