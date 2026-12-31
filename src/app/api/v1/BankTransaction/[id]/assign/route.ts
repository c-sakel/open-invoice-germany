/**
 * POST /api/v1/BankTransaction/{id}/assign — Umsatz zuordnen (Eingangsrechnung, Kategorie, Kasse; auch aufgeteilt).
 * Idempotency-Key ist Pflicht und zugleich der Schlüssel des Dienstes (Wiederholung = Replay).
 */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, assignTransaction } from "@/api/bank-accounting-actions";
import { assignResultSchema } from "@/api/serializers/bank-accounting";
import { bankAssignBodySchema } from "@/schemas/bank-accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await assignTransaction(ctx.orgId, ctx.params.id, ctx.body, key, ctx.actor, "api"));
}, { scope: "write" });

export const spec = {
  assign: {
    path: "/api/v1/BankTransaction/{id}/assign",
    method: "POST",
    summary: "Bankumsatz zuordnen (1 bis 20 Zeilen): Ziel INCOMING_PAYMENT, INCOMING_PAID, CATEGORY, CASH oder INCOME_PAYMENT (Einnahme ohne eigene Rechnung); expectedAllocatedCents Pflicht (Schutz vor parallelen Änderungen). Idempotency-Key-Header ist Pflicht und wird als idempotencyKey verwendet. Autobuchung und IBAN-Zuordnung gibt es nur in der Oberfläche",
    scope: "write",
    request: { body: bankAssignBodySchema },
    response: apiDataResponseSchema(assignResultSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: {
      400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.",
      409: "Buchhaltung nicht eingeschaltet (NOT_ENABLED), Umsatz nicht zuordenbar, Überzuordnung, Periode geschlossen, Geldkonto fehlt u. a. (Code in error.reason).",
    },
  },
} satisfies Record<string, RouteSpec>;
