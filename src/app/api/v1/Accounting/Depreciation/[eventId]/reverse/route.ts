/** POST /api/v1/Accounting/Depreciation/{eventId}/reverse — gebuchte AfA eines Anlageguts per Gegenbuchung aufheben. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { REPORT_IDEMPOTENCY_REQUIRED, reverseDepreciationAction } from "@/api/accounting-report-actions";
import { depreciationReversalSchema } from "@/api/serializers/accounting-report";
import { depreciationReverseBodySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ eventId: string }>(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, REPORT_IDEMPOTENCY_REQUIRED);
  return apiData(await reverseDepreciationAction(ctx.orgId, ctx.params.eventId, ctx.body, key, ctx.actor), 201);
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/Depreciation/{eventId}/reverse",
    method: "POST",
    summary: "Gebuchte Abschreibung (Ereignis eventId aus dem Anlagegut) per Gegenbuchung aufheben (year, reason 10 bis 500 Zeichen). Ist der Dezember geschlossen, steht die Gegenbuchung im ersten offenen Folgemonat (shifted). Danach kann der Lauf des Jahres für dieses Gut erneut gebucht werden. Wiederholung mit gleichem Schlüssel = replayed. Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: depreciationReverseBodySchema },
    response: apiDataResponseSchema(depreciationReversalSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: {
      400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.",
      404: "Abschreibung nicht gefunden (auch Abschreibung einer fremden Firma).",
      409: "ASSET_STATE, ALREADY_REVERSED, NO_OPEN_PERIOD, IDEMPOTENCY_CONFLICT, NOT_ENABLED u. a. (Code in error.reason).",
    },
  },
} satisfies Record<string, RouteSpec>;
