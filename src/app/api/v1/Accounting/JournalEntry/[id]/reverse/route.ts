/** POST /api/v1/Accounting/JournalEntry/{id}/reverse — Handbuchung per Gegenbuchung stornieren. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, reverseJournal } from "@/api/accounting-actions";
import { journalReversalSchema } from "@/api/serializers/accounting-incoming";
import { reverseReasonSchema } from "@/schemas/accounting-incoming";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await reverseJournal(ctx.orgId, ctx.params.id, ctx.body, ctx.actor));
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/JournalEntry/{id}/reverse",
    method: "POST",
    summary: "Handbuchung (oder gelöste Klärbuchung) per Gegenbuchung stornieren (Begründung 10 bis 500 Zeichen). Buchungen aus Rechnungen, Zahlungen und Eingangsbelegen werden über ihren Beleg storniert (ORIGIN_NOT_REVERSIBLE, 409). Idempotency-Key ist Pflicht",
    scope: "write",
    request: { body: reverseReasonSchema },
    response: apiDataResponseSchema(journalReversalSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Fachliche Ablehnung mit festem Text, Code in error.reason." },
  },
} satisfies Record<string, RouteSpec>;
