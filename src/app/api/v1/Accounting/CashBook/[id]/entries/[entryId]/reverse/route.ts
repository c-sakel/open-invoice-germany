/** POST /api/v1/Accounting/CashBook/{id}/entries/{entryId}/reverse — Kasseneintrag per Gegeneintrag stornieren. Idempotency-Key ist Pflicht. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, reverseEntry } from "@/api/bank-accounting-actions";
import { cashEntryResultSchema } from "@/api/serializers/bank-accounting";
import { cashReverseBodySchema } from "@/schemas/bank-accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string; entryId: string }>(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await reverseEntry(ctx.orgId, ctx.params.id, ctx.params.entryId, ctx.body, key, ctx.actor));
}, { scope: "write" });

export const spec = {
  reverse: {
    path: "/api/v1/Accounting/CashBook/{id}/entries/{entryId}/reverse",
    method: "POST",
    summary: "Kasseneintrag per Gegeneintrag stornieren (reason 10 bis 500 Zeichen); die Gegenbuchung darf den Bestand nicht negativ machen. Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: cashReverseBodySchema },
    response: apiDataResponseSchema(cashEntryResultSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "ALREADY_REVERSED, CASH_NEGATIVE, PERIOD_CLOSED u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
