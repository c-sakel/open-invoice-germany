/** POST /api/v1/Accounting/FixedAsset/{id}/dispose — Abgang (Verkauf oder Verschrottung) eines Anlageguts buchen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { REPORT_IDEMPOTENCY_REQUIRED, disposeAsset } from "@/api/accounting-report-actions";
import { fixedAssetDisposalSchema } from "@/api/serializers/accounting-report";
import { assetDisposeBodySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, REPORT_IDEMPOTENCY_REQUIRED);
  return apiData(await disposeAsset(ctx.orgId, ctx.params.id, ctx.body, key, ctx.actor), 201);
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/FixedAsset/{id}/dispose",
    method: "POST",
    summary: "Abgang eines Anlageguts buchen (date, kind SALE oder SCRAP, reason 10 bis 500 Zeichen): zeitanteilige AfA des Abgangsjahres und Restbuchwert werden gebucht, das Anlagekonto ausgebucht (bei Verkauf ohne Erlös; den Erlös bucht die Bankzuordnung). Wiederholung mit gleichem Schlüssel = replayed. Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: assetDisposeBodySchema },
    response: apiDataResponseSchema(fixedAssetDisposalSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 404: "Anlagegut nicht gefunden (auch Anlagegut einer fremden Firma).", 409: "ASSET_STATE (bereits abgegangen oder storniert), PERIOD_CLOSED, ACCOUNT_UNKNOWN, IDEMPOTENCY_CONFLICT, NOT_ENABLED u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
