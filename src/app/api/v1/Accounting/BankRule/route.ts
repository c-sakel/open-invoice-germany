/** /api/v1/Accounting/BankRule — Bankregeln lesen und anlegen. Eine Autobuchung lässt sich nur in der Oberfläche einschalten. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData, apiList } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, createRule, readBankRules } from "@/api/bank-accounting-actions";
import { bankRuleSchemaOut } from "@/api/serializers/bank-accounting";
import { bankRuleSchema } from "@/schemas/bank-accounting";
import { bankRuleListQuerySchema } from "@/schemas/bank-accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const items = await readBankRules(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams));
  return apiList(items, { total: items.length, limit: items.length, offset: 0 });
}, { scope: "read" });

export const POST = withApi(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await createRule(ctx.orgId, ctx.body, key, ctx.actor), 201);
}, { scope: "write" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/BankRule",
    method: "GET",
    summary: "Bankregeln der Firma (nach Priorität); archivierte nur mit includeArchived=true. Die eigene IBAN steht maskiert, ein Gegenkonto nur als Merker (hasCounterpartyIban)",
    scope: "read",
    request: { query: bankRuleListQuerySchema },
    response: z.object({ data: z.array(bankRuleSchemaOut), total: z.number().int(), limit: z.number().int(), offset: z.number().int() }),
    errors: [400, 401, 403, 429],
  },
  create: {
    path: "/api/v1/Accounting/BankRule",
    method: "POST",
    summary: "Bankregel anlegen (name, mindestens eine Bedingung, categoryKey; priority 1 bis 1000, Standard 100). Der Idempotency-Key-Header ist Pflicht und zugleich der Schlüssel der Regel (Wiederholung liefert die Regel mit replayed true). Felder zur Autobuchung werden mit 400 abgelehnt: sie gibt es nur in der Oberfläche",
    scope: "write",
    request: { body: bankRuleSchema },
    response: apiDataResponseSchema(bankRuleSchemaOut.extend({ replayed: z.boolean() })),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht), Eingabe ungültig oder Autobuchung im Rumpf.", 409: "RULE_INVALID (Kategorie unbrauchbar), IDEMPOTENCY_CONFLICT u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
