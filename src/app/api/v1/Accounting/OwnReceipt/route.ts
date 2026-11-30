/** POST /api/v1/Accounting/OwnReceipt — Eigenbeleg (Ersatzbeleg, nur Ausgaben) als PDF anlegen, optional sofort verknüpfen. Idempotency-Key ist Pflicht. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { BANK_IDEMPOTENCY_REQUIRED, createOwn } from "@/api/bank-accounting-actions";
import { ownReceiptResultSchema } from "@/api/serializers/bank-accounting";
import { ownReceiptBodySchema } from "@/schemas/bank-accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi(async (_req, ctx) => {
  const key = requireIdempotencyKey(ctx.idempotencyKey, BANK_IDEMPOTENCY_REQUIRED);
  return apiData(await createOwn(ctx.orgId, ctx.body, key, ctx.actor), 201);
}, { scope: "write" });

export const spec = {
  create: {
    path: "/api/v1/Accounting/OwnReceipt",
    method: "POST",
    summary: "Eigenbeleg für eine Ausgabe ohne Originalbeleg anlegen (date, amountCents brutto, payee, reason 10 bis 500 Zeichen; nie mit Vorsteuer, kein taxCode; categoryKey ohne Verknüpfung Pflicht, mit Verknüpfung gilt die Kategorie der Buchung); optional sofort an eine Zuordnung (assignmentId) oder einen Kassenbucheintrag (cashEntryId) verknüpfen. Wiederholung mit gleichem Schlüssel liefert den bestehenden Beleg (replayed). Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: ownReceiptBodySchema },
    response: apiDataResponseSchema(ownReceiptResultSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: {
      400: "Idempotency-Key fehlt (Pflicht) oder Eingabe ungültig.",
      409: "Buchhaltung nicht eingeschaltet (NOT_ENABLED), Kategorie unbrauchbar, IDEMPOTENCY_CONFLICT (gleicher Schlüssel, anderer Inhalt) u. a. (Code in error.reason). Eine nicht mögliche Verknüpfung steht in link.code; der Beleg bleibt abgelegt.",
    },
  },
} satisfies Record<string, RouteSpec>;
