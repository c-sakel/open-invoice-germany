/** /api/v1/Accounting/CashBook — Kassenbücher lesen und anlegen. Kein Kassensystem: nur das einfache Kassenbuch. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData, apiList } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, createCashBookAction, readCashBooks } from "@/api/bank-accounting-actions";
import { cashBookCreatedSchema, cashBookSchemaOut } from "@/api/serializers/bank-accounting";
import { cashBookSchema } from "@/schemas/bank-accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (_req, ctx) => {
  const items = await readCashBooks(ctx.orgId);
  return apiList(items, { total: items.length, limit: items.length, offset: 0 });
}, { scope: "read" });

export const POST = withApi(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await createCashBookAction(ctx.orgId, ctx.body, key, ctx.actor), 201);
}, { scope: "write" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/CashBook",
    method: "GET",
    summary: "Kassenbücher der Firma (nach Name) mit aktuellem Bestand (Journalsaldo des Kassenkontos)",
    scope: "read",
    response: z.object({ data: z.array(cashBookSchemaOut), total: z.number().int(), limit: z.number().int(), offset: z.number().int() }),
    errors: [401, 403, 429],
  },
  create: {
    path: "/api/v1/Accounting/CashBook",
    method: "POST",
    summary: "Kassenbuch anlegen (name; optional accountNumber eines vorhandenen Geldkontos, sonst das Kassenkonto der Buchungsregeln; fehlt es, CASH_ACCOUNT_MISMATCH). Kein Kassensystem: offene Ladenkasse und Registrierkasse sind nicht abgedeckt. Idempotency-Key-Header ist Pflicht und zugleich der Schlüssel des Kassenbuchs (Wiederholung liefert dasselbe Kassenbuch, replayed)",
    scope: "write",
    request: { body: cashBookSchema },
    response: apiDataResponseSchema(cashBookCreatedSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Buchhaltung nicht eingeschaltet (NOT_ENABLED), Konto unbekannt oder für die Kasse nicht geeignet u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
