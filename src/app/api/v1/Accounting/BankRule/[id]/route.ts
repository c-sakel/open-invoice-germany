/** PATCH /api/v1/Accounting/BankRule/{id} — Regel ändern (fehlendes Feld = unverändert, null = Bedingung entfernen). Idempotency-Key ist Pflicht. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, updateRule } from "@/api/bank-accounting-actions";
import { bankRuleSchemaOut } from "@/api/serializers/bank-accounting";
import { bankRuleUpdateSchema } from "@/schemas/bank-accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// withApi liest den Idempotency-Key nur bei POST; bei PATCH liest ihn der Handler (der Dienst erkennt Wiederholungen am Schlüssel).
export const PATCH = withApi<{ id: string }>(async (req, ctx) => {
  const key = requireIdempotencyKey(req.headers.get("idempotency-key") ?? undefined, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await updateRule(ctx.orgId, ctx.params.id, ctx.body, key, ctx.actor));
}, { scope: "write" });

export const spec = {
  patch: {
    path: "/api/v1/Accounting/BankRule/{id}",
    method: "PATCH",
    summary: "Bankregel ändern: fehlendes Feld = unverändert, null entfernt eine Bedingung; die IBAN-Bedingungen bleiben ohne Angabe bestehen. Idempotency-Key-Header ist Pflicht (gleiche Änderung erneut = replayed, andere Änderung = Konflikt). Felder zur Autobuchung werden mit 400 abgelehnt: sie gibt es nur in der Oberfläche",
    scope: "write",
    request: { body: bankRuleUpdateSchema },
    response: apiDataResponseSchema(bankRuleSchemaOut.extend({ changed: z.boolean(), replayed: z.boolean() })),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht), Eingabe ungültig oder Autobuchung im Rumpf.", 409: "RULE_INVALID, IDEMPOTENCY_CONFLICT u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
