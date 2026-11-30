/** POST /api/v1/Accounting/AccountGap — fehlendes Konto nachtragen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, addAccountGap } from "@/api/accounting-actions";
import { accountGapSchema } from "@/api/serializers/accounting-incoming";
import { clarifyMissingAccountSchema } from "@/domain/accounting/clarify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<Record<string, string>>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await addAccountGap(ctx.orgId, ctx.body, ctx.actor));
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/AccountGap",
    method: "POST",
    summary: "Fehlendes Konto nachtragen (number, name, optional systemKey und kind); wartende Aufgaben werden wieder freigegeben. Idempotency-Key ist Pflicht",
    scope: "write",
    request: { body: clarifyMissingAccountSchema },
    response: apiDataResponseSchema(accountGapSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Fachliche Ablehnung mit festem Text, Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
