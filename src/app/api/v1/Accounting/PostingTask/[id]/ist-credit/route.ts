/** GET/POST /api/v1/Accounting/PostingTask/{id}/ist-credit — Vorschau und Bestätigung der Gutschrift nach Zahlung bei Ist-Versteuerung. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, confirmIstCreditTask, previewIstCreditTask } from "@/api/accounting-actions";
import { istCreditPreviewSchema, postingResolutionSchema } from "@/api/serializers/accounting-incoming";
import { istCreditConfirmSchema } from "@/schemas/accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => apiData(await previewIstCreditTask(ctx.orgId, ctx.params.id)), { scope: "read" });

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await confirmIstCreditTask(ctx.orgId, ctx.params.id, ctx.body, ctx.actor));
}, { scope: "write" });

export const spec = {
  preview: {
    path: "/api/v1/Accounting/PostingTask/{id}/ist-credit",
    method: "GET",
    summary: "Vorschau der Buchung einer Gutschrift nach Zahlung bei Ist-Versteuerung (Zeilen, Datum, Prüfsumme); es wird nichts gebucht",
    scope: "read",
    response: apiDataResponseSchema(istCreditPreviewSchema),
    errors: [400, 401, 403, 404, 409, 429],
  },
  confirm: {
    path: "/api/v1/Accounting/PostingTask/{id}/ist-credit",
    method: "POST",
    summary: "Gutschrift nach Zahlung bei Ist-Versteuerung bestätigen und buchen; mit digest aus der Vorschau wird eine geänderte Planung nicht gebucht (409 TASK_STATE, Detail PREVIEW_CHANGED). Idempotency-Key ist Pflicht",
    scope: "write",
    request: { body: istCreditConfirmSchema },
    response: apiDataResponseSchema(postingResolutionSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Aufgabe hat nicht den erforderlichen Zustand, Periode geschlossen u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
