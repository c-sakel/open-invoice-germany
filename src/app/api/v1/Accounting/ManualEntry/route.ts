/** POST /api/v1/Accounting/ManualEntry — Handbuchung (je Kategorie oder als Kontenpaar). */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, createManual } from "@/api/accounting-actions";
import { manualEntryResultSchema } from "@/api/serializers/accounting-incoming";
import { manualEntrySchema } from "@/schemas/accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await createManual(ctx.orgId, ctx.body, ctx.actor));
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/ManualEntry",
    method: "POST",
    summary: "Handbuchung: mode CATEGORY (Kategorie, Richtung, Brutto, Geldkonto) oder ACCOUNTS (Soll-/Habenkonto, Betrag); Datum (date), Text, Begründung und idempotencyKey (8 bis 100 Zeichen) sind Pflicht. Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: manualEntrySchema },
    response: apiDataResponseSchema(manualEntryResultSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Periode geschlossen, Konto unbekannt oder archiviert, IDEMPOTENCY_CONFLICT u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
