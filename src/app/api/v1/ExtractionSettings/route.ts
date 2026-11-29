/** GET /api/v1/ExtractionSettings — Status der KI-Auslesung (nur lesen: ohne Schlüssel, ohne volle Adresse, nur Host). Eingestellt wird nur in der Oberfläche. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { extractionStatusSchema, serializeExtractionStatus } from "@/api/serializers/extraction";
import { getExtractionStatus } from "@/domain/extraction/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (_req, ctx) => apiData(serializeExtractionStatus(await getExtractionStatus(ctx.orgId))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/ExtractionSettings",
    method: "GET",
    summary: "Status der KI-Auslesung (eingeschaltet, Host, Modell, Tageslimit, heute genutzt); kein Schlüssel, kein Schreibweg",
    scope: "read",
    response: apiDataResponseSchema(extractionStatusSchema),
    errors: [401, 403, 429, 500],
  },
} satisfies Record<string, RouteSpec>;
