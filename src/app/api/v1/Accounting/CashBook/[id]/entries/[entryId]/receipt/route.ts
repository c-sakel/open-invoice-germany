/** POST /api/v1/Accounting/CashBook/{id}/entries/{entryId}/receipt — Beleg an einen Kategorie-Eintrag des Kassenbuchs verknüpfen. Idempotency-Key ist Pflicht. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, linkCashEntryReceipt } from "@/api/bank-accounting-actions";
import { receiptLinkResultSchema } from "@/api/serializers/bank-accounting";
import { cashReceiptLinkBodySchema } from "@/schemas/bank-accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string; entryId: string }>(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await linkCashEntryReceipt(ctx.orgId, ctx.params.id, ctx.params.entryId, ctx.body, key, ctx.actor));
}, { scope: "write" });

export const spec = {
  link: {
    path: "/api/v1/Accounting/CashBook/{id}/entries/{entryId}/receipt",
    method: "POST",
    summary: "Beleg (Eingangsbeleg der Firma) nachträglich an einen Kategorie-Eintrag des Kassenbuchs verknüpfen: incomingInvoiceId. Der Brutto-Betrag des Belegs muss dem des Eintrags entsprechen. Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: cashReceiptLinkBodySchema },
    response: apiDataResponseSchema(receiptLinkResultSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: {
      400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.",
      409: "RECEIPT_AMOUNT_MISMATCH, RECEIPT_TAX_MISMATCH (Beleg weist weniger Steuer aus als gebucht), ASSIGNMENT_STATE (Eintrag storniert, kein Kategorie-Eintrag oder schon mit anderem Beleg) u. a. (Code in error.reason).",
    },
  },
} satisfies Record<string, RouteSpec>;
