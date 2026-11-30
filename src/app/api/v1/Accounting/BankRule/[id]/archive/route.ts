/** POST /api/v1/Accounting/BankRule/{id}/archive — Regel archivieren (treffen nie wieder, bleiben im Protokoll). Idempotency-Key ist Pflicht. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, archiveRule } from "@/api/bank-accounting-actions";
import { bankRuleSchemaOut } from "@/api/serializers/bank-accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await archiveRule(ctx.orgId, ctx.params.id, key, ctx.actor));
}, { scope: "write" });

export const spec = {
  archive: {
    path: "/api/v1/Accounting/BankRule/{id}/archive",
    method: "POST",
    summary: "Bankregel archivieren; schon archiviert = changed false. Idempotency-Key-Header ist Pflicht",
    scope: "write",
    response: apiDataResponseSchema(bankRuleSchemaOut.extend({ changed: z.boolean(), replayed: z.boolean() })),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht)." },
  },
} satisfies Record<string, RouteSpec>;
