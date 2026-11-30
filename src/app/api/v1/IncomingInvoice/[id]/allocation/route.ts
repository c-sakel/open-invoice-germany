/** GET/PUT /api/v1/IncomingInvoice/{id}/allocation — Kontierung mit Vorschlag lesen bzw. speichern (ersetzt alle Zeilen). */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readIncomingAccounting, saveAllocation } from "@/api/accounting-actions";
import { incomingAccountingSchema } from "@/api/serializers/accounting-incoming";
import { allocationSaveSchema } from "@/schemas/accounting-incoming";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => apiData(await readIncomingAccounting(ctx.orgId, ctx.params.id)), { scope: "read" });

export const PUT = withApi<{ id: string }>(async (_req, ctx) => apiData(await saveAllocation(ctx.orgId, ctx.params.id, ctx.body, ctx.actor)), { scope: "write" });

export const spec = {
  get: {
    path: "/api/v1/IncomingInvoice/{id}/allocation",
    method: "GET",
    summary: "Kontierung, Kontierungsvorschlag, Buchung, Zahlungen, offener Betrag und Sperrgründe einer Eingangsrechnung (nur lesend)",
    scope: "read",
    response: apiDataResponseSchema(incomingAccountingSchema),
    errors: [401, 403, 404, 429],
  },
  put: {
    path: "/api/v1/IncomingInvoice/{id}/allocation",
    method: "PUT",
    summary: "Kontierung speichern (ersetzt alle Zeilen; Netto, Steuerschlüssel, Steuer je Zeile). Wiederholung mit gleichen Zeilen ist unschädlich; ein gebuchter Beleg ist gesperrt",
    scope: "write",
    request: { body: allocationSaveSchema },
    response: apiDataResponseSchema(incomingAccountingSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 409: "Buchhaltung nicht eingeschaltet, Beleg gebucht oder nicht buchbar, Kategorie unbrauchbar, Steuer weicht ab (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
