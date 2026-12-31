/** /api/v1/Accounting/CashBook/{id}/entries — Monatsliste des Kassenbuchs lesen, Kasseneintrag buchen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, addEntry, readCashEntries } from "@/api/bank-accounting-actions";
import { cashBookMonthSchema, cashEntryResultSchema } from "@/api/serializers/bank-accounting";
import { cashEntryBodySchema, cashMonthQuerySchema } from "@/schemas/bank-accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (req, ctx) => apiData(await readCashEntries(ctx.orgId, ctx.params.id, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await addEntry(ctx.orgId, ctx.params.id, ctx.body, key, ctx.actor), 201);
}, { scope: "write" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/CashBook/{id}/entries",
    method: "GET",
    summary: "Monatsliste eines Kassenbuchs mit Anfangs- und Endbestand, Bestand nach jeder Zeile und Tagen mit negativem Tagesendbestand. year und month (Berliner Monat), ohne Angabe der laufende Monat",
    scope: "read",
    request: { query: cashMonthQuerySchema },
    response: apiDataResponseSchema(cashBookMonthSchema),
    errors: [400, 401, 403, 404, 429],
  },
  add: {
    path: "/api/v1/Accounting/CashBook/{id}/entries",
    method: "POST",
    summary: "Kasseneintrag buchen: date (nicht in der Zukunft), direction IN oder OUT, amountCents brutto, categoryKey, optional taxCode und receiptId, text. Der Kassenbestand darf nicht negativ werden. Idempotency-Key-Header ist Pflicht und zugleich der Schlüssel des Eintrags",
    scope: "write",
    request: { body: cashEntryBodySchema },
    response: apiDataResponseSchema(cashEntryResultSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "CASH_NEGATIVE (Bestand würde negativ), CASH_BOOK_ARCHIVED, PERIOD_CLOSED, RECEIPT_AMOUNT_MISMATCH, RECEIPT_TAX_MISMATCH (Beleg weist weniger Steuer aus als gebucht), NOT_ENABLED u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
