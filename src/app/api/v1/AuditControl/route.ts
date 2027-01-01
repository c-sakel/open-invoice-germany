/** GET /api/v1/AuditControl — Stand der Kontrollen (internes Kontrollsystem), frisch gerechnet, nur lesend. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { publicControls } from "@/domain/audit/controls/public";
import { controlStateResponseSchema } from "@/schemas/audit-controls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (_req, ctx) => apiData(await publicControls(ctx.orgId)), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/AuditControl",
    method: "GET",
    summary: "Stand der Kontrollen der Buchführung (Ampel je Kontrolle, ohne die Kontrollen zum Zugang)",
    scope: "read",
    response: apiDataResponseSchema(controlStateResponseSchema),
    errors: [401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
