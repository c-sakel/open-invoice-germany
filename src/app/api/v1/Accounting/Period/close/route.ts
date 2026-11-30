/** POST /api/v1/Accounting/Period/close — einen abgelaufenen Monat schließen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { IDEMPOTENCY_REQUIRED, closeAccountingPeriod } from "@/api/accounting-actions";
import { accountingPeriodCloseSchema } from "@/api/serializers/accounting-incoming";
import { periodCloseSchema } from "@/schemas/accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<Record<string, string>>(async (_req, ctx) => {
  requireIdempotencyKey(ctx.idempotencyKey, IDEMPOTENCY_REQUIRED);
  return apiData(await closeAccountingPeriod(ctx.orgId, ctx.body, ctx.actor));
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/Period/close",
    method: "POST",
    summary: "Einen abgelaufenen Monat schließen (year, month); Vormonate müssen zu sein, offene oder blockierte Aufgaben im Monat verhindern das Schließen. Offene und ignorierte Bankumsätze sowie fehlende Belege im Monat werden nur gemeldet (openBankTransactions, ignoredBankTransactions, missingReceipts). Wiederöffnen nur in der Oberfläche. Idempotency-Key ist Pflicht",
    scope: "write",
    request: { body: periodCloseSchema },
    response: apiDataResponseSchema(accountingPeriodCloseSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.", 409: "Monat nicht beendet, Vormonat offen, offene Aufgaben, bereits geschlossen u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
