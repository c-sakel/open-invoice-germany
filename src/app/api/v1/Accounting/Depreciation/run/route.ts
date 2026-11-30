/** POST /api/v1/Accounting/Depreciation/run — AfA-Jahreslauf buchen (nur mit dem Hash der angezeigten Vorschau). */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { REPORT_IDEMPOTENCY_REQUIRED, runDepreciationAction } from "@/api/accounting-report-actions";
import { depreciationRunSchemaOut } from "@/api/serializers/accounting-report";
import { depreciationRunBodySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, REPORT_IDEMPOTENCY_REQUIRED);
  return apiData(await runDepreciationAction(ctx.orgId, ctx.body, key, ctx.actor), 201);
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/Depreciation/run",
    method: "POST",
    summary: "Abschreibungslauf eines Jahres buchen (year, previewHash der zuvor gelesenen Vorschau): je Anlagegut eine Buchung zum 31.12., genau einmal je Gut und Jahr. Hat sich die Vorschau inzwischen geändert, wird nichts gebucht (PREVIEW_CHANGED). Wiederholung mit gleichem Schlüssel = replayed. Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: depreciationRunBodySchema },
    response: apiDataResponseSchema(depreciationRunSchemaOut),
    errors: [400, 401, 403, 409, 429],
    errorNotes: {
      400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.",
      409: "PREVIEW_CHANGED (Vorschau neu laden und prüfen), PERIOD_CLOSED, DEPRECIATION_EXISTS, IDEMPOTENCY_CONFLICT, NOT_ENABLED u. a. (Code in error.reason).",
    },
  },
} satisfies Record<string, RouteSpec>;
