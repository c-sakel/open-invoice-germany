/** POST /api/v1/Accounting/Withdrawal — unentgeltliche Wertabgabe (Entnahme) buchen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { REPORT_IDEMPOTENCY_REQUIRED, bookWithdrawalAction } from "@/api/accounting-report-actions";
import { withdrawalResultSchema } from "@/api/serializers/accounting-report";
import { withdrawalBodySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, REPORT_IDEMPOTENCY_REQUIRED);
  return apiData(await bookWithdrawalAction(ctx.orgId, ctx.body, key, ctx.actor), 201);
}, { scope: "write" });

export const spec = {
  post: {
    path: "/api/v1/Accounting/Withdrawal",
    method: "POST",
    summary: "Unentgeltliche Wertabgabe buchen (categoryKey einer Wertabgabe-Kategorie, date, netCents: Bemessungsgrundlage netto, die der Bediener angibt; reason 10 bis 500 Zeichen): Gebucht wird die Privatentnahme brutto gegen Erlös und Umsatzsteuer (sofort fällig, auch bei Ist-Versteuerung); bei Kleinunternehmern (§ 19 UStG) ohne Umsatzsteuer und ohne Kennzahl; keine Automatik, kein Fahrtenbuch. Wiederholung mit gleichem Schlüssel = replayed. Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: withdrawalBodySchema },
    response: apiDataResponseSchema(withdrawalResultSchema),
    errors: [400, 401, 403, 409, 429],
    errorNotes: {
      400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.",
      409: "WITHDRAWAL_CATEGORY, PERIOD_CLOSED, BOOKING_DATE_INVALID, IDEMPOTENCY_CONFLICT, NOT_ENABLED u. a. (Code in error.reason).",
    },
  },
} satisfies Record<string, RouteSpec>;
