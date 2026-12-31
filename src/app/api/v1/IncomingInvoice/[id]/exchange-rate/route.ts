/** PUT /api/v1/IncomingInvoice/{id}/exchange-rate — Wechselkurs eines Belegs in Fremdwährung speichern oder entfernen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { saveFxRate } from "@/api/accounting-actions";
import { incomingAccountingSchema } from "@/api/serializers/accounting-incoming";
import { incomingFxRateInputSchema } from "@/schemas/accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = withApi<{ id: string }>(async (_req, ctx) => apiData(await saveFxRate(ctx.orgId, ctx.params.id, ctx.body, ctx.actor)), { scope: "write" });

export const spec = {
  put: {
    path: "/api/v1/IncomingInvoice/{id}/exchange-rate",
    method: "PUT",
    summary: "Wechselkurs eines Belegs in Fremdwährung speichern (rate = Fremdwährung je Euro; ohne rate gilt der Vorschlag, null entfernt ihn). Danach stehen alle Beträge des Belegs in Euro; ein gebuchter Beleg ist gesperrt",
    scope: "write",
    request: { body: incomingFxRateInputSchema },
    response: apiDataResponseSchema(incomingAccountingSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Kurs ungültig, Beleg in Euro oder kein Kurs für den Vorschlag vorhanden.", 409: "Buchhaltung nicht eingeschaltet, Beleg gebucht oder nicht buchbar (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
