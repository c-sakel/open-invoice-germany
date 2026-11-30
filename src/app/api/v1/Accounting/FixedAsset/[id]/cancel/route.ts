/** POST /api/v1/Accounting/FixedAsset/{id}/cancel — Anlagegut stornieren (nur ohne gebuchte AfA und ohne Abgang). */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { REPORT_IDEMPOTENCY_REQUIRED, cancelAsset } from "@/api/accounting-report-actions";
import { fixedAssetCancellationSchema } from "@/api/serializers/accounting-report";
import { assetCancelBodySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, REPORT_IDEMPOTENCY_REQUIRED);
  return apiData(await cancelAsset(ctx.orgId, ctx.params.id, ctx.body, key, ctx.actor), 201);
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/FixedAsset/{id}/cancel",
    method: "POST",
    summary: "Anlagegut stornieren (reason 10 bis 500 Zeichen): nur, solange keine AfA gebucht und kein Abgang erfasst ist; bei Altbestand wird die Eröffnungsbuchung gegengebucht, eine Anschaffungszeile wird für ein neues Anlagegut wieder freigegeben. Wiederholung mit gleichem Schlüssel = replayed. Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: assetCancelBodySchema },
    response: apiDataResponseSchema(fixedAssetCancellationSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 404: "Anlagegut nicht gefunden (auch Anlagegut einer fremden Firma).", 409: "DEPRECIATION_EXISTS (AfA gebucht), ASSET_STATE (abgegangen oder bereits storniert), PERIOD_CLOSED, IDEMPOTENCY_CONFLICT, NOT_ENABLED u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
