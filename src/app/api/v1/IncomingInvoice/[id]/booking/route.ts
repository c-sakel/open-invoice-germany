/** POST /api/v1/IncomingInvoice/{id}/booking — Eingangsrechnung buchen (offen oder bezahlt). */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, bookIncoming } from "@/api/accounting-actions";
import { incomingBookingSchema } from "@/api/serializers/accounting-incoming";
import { incomingBookSchema } from "@/schemas/accounting-incoming";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await bookIncoming(ctx.orgId, ctx.params.id, ctx.body, ctx.actor));
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/IncomingInvoice/{id}/booking",
    method: "POST",
    summary: "Eingangsrechnung buchen (mode OPEN oder PAID, bei PAID Geldkonto Pflicht, optional Buchungsdatum JJJJ-MM-TT). Idempotency-Key ist Pflicht; Wiederholung liefert dieselbe Antwort (Header Idempotent-Replayed)",
    scope: "write",
    request: { body: incomingBookSchema },
    response: apiDataResponseSchema(incomingBookingSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Nicht kontiert, Summe weicht ab, Beleg gebucht, Periode geschlossen, Fremdwährung ohne Kurs u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
