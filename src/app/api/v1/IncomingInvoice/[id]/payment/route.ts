/** GET/POST /api/v1/IncomingInvoice/{id}/payment — Zahlungen lesen bzw. eine Zahlung zur Eingangsrechnung erfassen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, readIncomingAccounting, recordPayment } from "@/api/accounting-actions";
import { incomingPaymentBookingSchema } from "@/api/serializers/accounting-incoming";
import { incomingPaymentSchema } from "@/schemas/accounting-incoming";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paymentListSchema = z.object({
  openCents: z.number().int().nullable().describe("Offener Betrag; null bei ungebuchtem Beleg."),
  openDirection: z.string().nullable().describe("PAYABLE | RECEIVABLE | null."),
  skontoSuggestion: z.object({ until: z.string(), percentBp: z.number().int(), discountCents: z.number().int(), payCents: z.number().int() }).nullable(),
  payments: z.array(
    z.object({
      id: z.string(),
      amountCents: z.number().int(),
      skontoCents: z.number().int(),
      paidAt: z.string(),
      moneyAccountNumber: z.number().int(),
      journalEntryId: z.string(),
      reversesPaymentId: z.string().nullable(),
      active: z.boolean(),
      note: z.string().nullable(),
      createdBy: z.string(),
      createdAt: z.string().nullable(),
    }),
  ),
});

export const GET = withApi<{ id: string }>(async (_req, ctx) => {
  const v = await readIncomingAccounting(ctx.orgId, ctx.params.id);
  return apiData({ openCents: v.openCents, openDirection: v.openDirection, skontoSuggestion: v.skontoSuggestion, payments: v.payments });
}, { scope: "read" });

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await recordPayment(ctx.orgId, ctx.params.id, ctx.body, ctx.actor));
}, { scope: "write" });

export const spec = {
  list: {
    path: "/api/v1/IncomingInvoice/{id}/payment",
    method: "GET",
    summary: "Zahlungen einer Eingangsrechnung mit offenem Betrag und Skonto-Vorschlag (nur lesend)",
    scope: "read",
    response: apiDataResponseSchema(paymentListSchema),
    errors: [401, 403, 404, 429],
  },
  create: {
    path: "/api/v1/IncomingInvoice/{id}/payment",
    method: "POST",
    summary: "Zahlung erfassen (Betrag, Skonto, Zahltag JJJJ-MM-TT, Geldkonto, Notiz). Idempotency-Key ist Pflicht; das Feld idempotencyKey (UUID) macht die Zahlung zusätzlich je Beleg wiederholbar",
    scope: "write",
    request: { body: incomingPaymentSchema },
    response: apiDataResponseSchema(incomingPaymentBookingSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Beleg nicht gebucht, Betrag übersteigt den offenen Betrag, Periode geschlossen, IDEMPOTENCY_CONFLICT u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
