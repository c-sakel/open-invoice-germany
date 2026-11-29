/** GET /api/v1/IncomingInvoice/{id}/extraction — Ausleseergebnisse (ohne Rohdaten) und zusammengeführter Vorschlag mit Herkunft je Feld; IBAN maskiert. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { incomingExtractionsSchema, serializeIncomingExtractions } from "@/api/serializers/extraction";
import { getIncomingExtractions } from "@/domain/incoming/extract/read";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => apiData(serializeIncomingExtractions(await getIncomingExtractions(ctx.orgId, ctx.params.id))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/IncomingInvoice/{id}/extraction",
    method: "GET",
    summary: "Ausleseergebnisse einer Eingangsrechnung und zusammengeführter Vorschlag mit Herkunft je Feld (IBAN maskiert)",
    scope: "read",
    response: apiDataResponseSchema(incomingExtractionsSchema),
    errors: [401, 403, 404, 429, 500],
  },
} satisfies Record<string, RouteSpec>;
