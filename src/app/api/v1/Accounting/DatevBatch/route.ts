/**
 * /api/v1/Accounting/DatevBatch — DATEV-Stapel aus dem Journal der Buchhaltung (Scope admin wie `DatevExport`).
 * GET ?year=: Übergabestand der zwölf Monate. POST: Übergabe oder Vorschau (`dryRun`). Das ZIP eines Laufs liefert
 * `GET /api/v1/DatevExport/{id}/file`, das Protokoll aller Läufe `GET /api/v1/DatevExport`.
 */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData, apiList } from "@/api/response";
import { apiDataResponseSchema, apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { batchMonthSchema, datevExportSchema, journalBatchPlanSchema, serializeBatchMonth, serializeDatevExport, serializeJournalBatchPlan } from "@/api/serializers/datev";
import { journalBatchStatus, planJournalBatch, runJournalBatch } from "@/domain/accounting/datev/run";
import { rateLimit } from "@/lib/rate-limit";
import { journalBatchRequestSchema, journalBatchStatusQuerySchema } from "@/schemas/accounting-datev";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const q = journalBatchStatusQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  const rows = (await journalBatchStatus(ctx.orgId, q.year)).map(serializeBatchMonth);
  return apiList(rows, { total: rows.length, limit: rows.length, offset: 0 });
}, { scope: "admin" });

export const POST = withApi(async (_req, ctx) => {
  rateLimit(`datev-export:${ctx.orgId}`, { limit: 10, windowMs: 60_000 });
  const input = journalBatchRequestSchema.parse(ctx.body ?? {});
  if (input.dryRun === true) return apiData(serializeJournalBatchPlan(await planJournalBatch(ctx.orgId, input)), 200);
  return apiData(serializeDatevExport(await runJournalBatch(ctx.orgId, input, ctx.actor)), 201);
}, { scope: "admin" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/DatevBatch",
    method: "GET",
    summary: "Übergabestand der zwölf Monate eines Jahres (year, 2000 bis 2099): geschlossen, übergeben mit Zeitpunkt, Nachtrag offen",
    scope: "admin",
    request: { query: journalBatchStatusQuerySchema },
    response: apiListResponseSchema(batchMonthSchema),
    errors: [400, 401, 403, 429],
  },
  create: {
    path: "/api/v1/Accounting/DatevBatch",
    method: "POST",
    summary: "Monat aus dem Journal als DATEV-Stapel übergeben (alle Herkünfte, samt Nachträgen); dryRun=true liefert nur die Vorschau mit Prüfungen und schreibt nichts",
    scope: "admin",
    request: { body: journalBatchRequestSchema },
    response: apiDataResponseSchema(z.union([datevExportSchema, journalBatchPlanSchema])),
    errors: [400, 401, 403, 409, 422, 429],
    errorNotes: {
      409: "NOT_ENABLED (Buchhaltung nicht eingeschaltet) oder NOTHING_TO_EXPORT (alles schon übergeben); fachlicher Code in error.reason.",
      422: "CHECKS_FAILED: Monat nicht geschlossen, offene Buchungsaufgaben, fehlende Angaben, unvollständiges Geschäftsjahr; Liste in error.details.issues.",
    },
  },
} satisfies Record<string, RouteSpec>;
