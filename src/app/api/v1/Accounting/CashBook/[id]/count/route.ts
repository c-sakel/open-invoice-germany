/** POST /api/v1/Accounting/CashBook/{id}/count — Kassensturz: gezählten Bestand erfassen, eine Differenz wird gebucht. Idempotency-Key ist Pflicht. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, countCashBook } from "@/api/bank-accounting-actions";
import { cashCountResultSchema } from "@/api/serializers/bank-accounting";
import { cashCountBodySchema } from "@/schemas/bank-accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await countCashBook(ctx.orgId, ctx.params.id, ctx.body, key, ctx.actor), 201);
}, { scope: "write" });

export const spec = {
  count: {
    path: "/api/v1/Accounting/CashBook/{id}/count",
    method: "POST",
    summary: "Kassensturz: gezählten Bestand (countedCents) zum Tag (date) gegen den Buchbestand erfassen. Bei einer Differenz ist differenceCategoryKey Pflicht (Mehrbetrag = Einnahme, Fehlbetrag = Ausgabe, ohne Steuer). Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: cashCountBodySchema },
    response: apiDataResponseSchema(cashCountResultSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "CASH_DIFF_CATEGORY_REQUIRED, CASH_NEGATIVE, PERIOD_CLOSED, NOT_ENABLED u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
