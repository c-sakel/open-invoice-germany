/** POST /api/v1/BankTransaction/{id}/assign/{assignmentId}/undo — Zuordnung per Gegenbuchung zurücknehmen. Idempotency-Key ist Pflicht. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, undoTransactionAssignment } from "@/api/bank-accounting-actions";
import { undoResultSchema } from "@/api/serializers/bank-accounting";
import { bankUndoBodySchema } from "@/schemas/bank-accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string; assignmentId: string }>(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await undoTransactionAssignment(ctx.orgId, ctx.params.id, ctx.params.assignmentId, ctx.body, key, ctx.actor));
}, { scope: "write" });

export const spec = {
  undo: {
    path: "/api/v1/BankTransaction/{id}/assign/{assignmentId}/undo",
    method: "POST",
    summary: "Eine Zuordnung des Umsatzes per Gegenbuchung zurücknehmen (reason 10 bis 500 Zeichen). Ein geschlossener Monat verschiebt das Datum der Gegenbuchung (shifted). Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: bankUndoBodySchema },
    response: apiDataResponseSchema(undoResultSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Zuordnung schon zurückgenommen oder Umsatz nicht in einem rücknehmbaren Zustand u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
