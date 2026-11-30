/** GET/POST /api/v1/Accounting/FixedAsset — Anlagegüter auflisten und anlegen (aus Buchungszeile, manuell oder als Altbestand). */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { REPORT_IDEMPOTENCY_REQUIRED, createAsset, readAssets } from "@/api/accounting-report-actions";
import { fixedAssetResultSchema, fixedAssetSchema } from "@/api/serializers/accounting-report";
import { fixedAssetCreateBodySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (_req, ctx) => apiData(await readAssets(ctx.orgId)), { scope: "read" });

export const POST = withApi(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, REPORT_IDEMPOTENCY_REQUIRED);
  return apiData(await createAsset(ctx.orgId, ctx.body, key, ctx.actor), 201);
}, { scope: "write" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/FixedAsset",
    method: "GET",
    summary: "Alle Anlagegüter der Firma nach Nummer mit Status (ACTIVE, DISPOSED, CANCELLED) und Buchwert zum heutigen Tag",
    scope: "read",
    response: apiDataResponseSchema(z.array(fixedAssetSchema)),
    errors: [401, 403, 409, 429],
    errorNotes: { 409: "NOT_ENABLED (Buchhaltung nicht eingeschaltet)." },
  },
  create: {
    path: "/api/v1/Accounting/FixedAsset",
    method: "POST",
    summary: "Anlagegut anlegen: source LINE (acquisitionLineId, optional acquisitionDate), MANUAL (acquisitionDate, costCents, ledgerAccountId) oder OPENING (Altbestand: acquisitionDate, costCents, openingBookValueCents, openingRemainingMonths, ledgerAccountId, optional takeoverMonth); name, group, method (LINEAR mit usefulLifeMonths, GWG, POOL). Anschaffungskosten, Datum, Methode und Konto sind danach unveränderlich. Wiederholung mit gleichem Schlüssel liefert das bestehende Anlagegut (replayed). Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: fixedAssetCreateBodySchema },
    response: apiDataResponseSchema(fixedAssetResultSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: {
      400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.",
      404: "Buchungszeile nicht gefunden (auch Zeile einer fremden Firma).",
      409: "ASSET_LINE_INVALID, ASSET_LINE_TAKEN, ASSET_ACCOUNT_MISSING, ASSET_LIMIT, POOL_ELECTION_CONFLICT, PERIOD_CLOSED, IDEMPOTENCY_CONFLICT, NOT_ENABLED u. a. (Code in error.reason).",
    },
  },
} satisfies Record<string, RouteSpec>;
