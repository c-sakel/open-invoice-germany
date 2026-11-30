/** POST /api/v1/Accounting/CashBook/{id}/archive — Kassenbuch archivieren (nur bei Bestand 0). Idempotency-Key ist Pflicht. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, archiveCashBookAction } from "@/api/bank-accounting-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await archiveCashBookAction(ctx.orgId, ctx.params.id, key, ctx.actor));
}, { scope: "write" });

export const spec = {
  archive: {
    path: "/api/v1/Accounting/CashBook/{id}/archive",
    method: "POST",
    summary: "Kassenbuch archivieren (nur bei Bestand 0; es bleibt lesbar, erhält aber keine neuen Einträge); schon archiviert = changed false. Idempotency-Key-Header ist Pflicht",
    scope: "write",
    response: apiDataResponseSchema(z.object({ id: z.string(), changed: z.boolean() })),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht).", 409: "Buchhaltung nicht eingeschaltet (NOT_ENABLED) oder Bestand ungleich 0 (CASH_NOT_EMPTY); Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
