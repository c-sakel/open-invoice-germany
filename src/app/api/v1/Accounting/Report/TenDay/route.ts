/** GET/POST /api/v1/Accounting/Report/TenDay — Vorschläge der 10-Tage-Regel (§ 11 EStG) lesen und je Geldbuchung entscheiden. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { REPORT_IDEMPOTENCY_REQUIRED, decideTenDayAction, readTenDayCandidates } from "@/api/accounting-report-actions";
import { tenDayCandidateSchema, tenDayDecisionSchemaOut } from "@/api/serializers/accounting-report";
import { tenDayDecisionBodySchema, tenDayQuerySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readTenDayCandidates(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const POST = withApi(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, REPORT_IDEMPOTENCY_REQUIRED);
  return apiData(await decideTenDayAction(ctx.orgId, ctx.body, key, ctx.actor), 201);
}, { scope: "write" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/Report/TenDay",
    method: "GET",
    summary: "Vorschläge der 10-Tage-Regel für ein Berichtsjahr (year): Geldbuchungen im Fenster 22.12. bis 10.01. mit Zieljahr, Fälligkeitsvorschlag und der aktiven Entscheidung. Nur lesend",
    scope: "read",
    request: { query: tenDayQuerySchema },
    response: apiDataResponseSchema(z.array(tenDayCandidateSchema)),
    errors: [400, 401, 403, 409, 429],
    errorNotes: { 400: "Parameter ungültig.", 409: "NOT_ENABLED, NOT_SET_UP u. a. (Code in error.reason)." },
  },
  decide: {
    path: "/api/v1/Accounting/Report/TenDay",
    method: "POST",
    summary: "Jahreszuordnung einer Geldbuchung nach der 10-Tage-Regel bestätigen oder widerrufen (journalEntryId, targetYear, dueDate, decision CONFIRMED | REVOKED, reason 10 bis 500 Zeichen bei Widerruf). Wiederholung mit gleichem Schlüssel liefert die bestehende Entscheidung (replayed). Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: tenDayDecisionBodySchema },
    response: apiDataResponseSchema(tenDayDecisionSchemaOut),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: {
      400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.",
      404: "Buchung nicht gefunden (auch Buchung einer fremden Firma).",
      409: "EUER_DECISION_WINDOW, EUER_DECISION_CATEGORY, EUER_DECISION_STATE, FISCAL_YEAR_MISSING, IDEMPOTENCY_CONFLICT, NOT_ENABLED u. a. (Code in error.reason).",
    },
  },
} satisfies Record<string, RouteSpec>;
