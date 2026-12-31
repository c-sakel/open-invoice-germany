/** POST /api/v1/BankTransaction/{id}/receipt — Beleg an eine Kategorie-Zuordnung des Umsatzes verknüpfen. Idempotency-Key ist Pflicht. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, linkTransactionReceipt } from "@/api/bank-accounting-actions";
import { receiptLinkResultSchema } from "@/api/serializers/bank-accounting";
import { bankReceiptLinkBodySchema } from "@/schemas/bank-accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await linkTransactionReceipt(ctx.orgId, ctx.params.id, ctx.body, key, ctx.actor));
}, { scope: "write" });

export const spec = {
  link: {
    path: "/api/v1/BankTransaction/{id}/receipt",
    method: "POST",
    summary: "Beleg (Eingangsbeleg der Firma) an eine Kategorie-Zuordnung dieses Umsatzes verknüpfen: assignmentId, incomingInvoiceId. Der Brutto-Betrag des Belegs muss dem der Zuordnung entsprechen. Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: bankReceiptLinkBodySchema },
    response: apiDataResponseSchema(receiptLinkResultSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: {
      400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.",
      409: "RECEIPT_AMOUNT_MISMATCH (Betrag weicht ab; Zuordnung zurücknehmen und Beleg kontiert buchen), RECEIPT_TAX_MISMATCH (Beleg weist weniger Steuer aus als gebucht), ASSIGNMENT_STATE (Zuordnung zurückgenommen oder schon mit anderem Beleg) u. a. (Code in error.reason).",
    },
  },
} satisfies Record<string, RouteSpec>;
