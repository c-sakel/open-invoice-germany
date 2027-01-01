/** GET /api/v1/AuditControl/reports — festgehaltene Kontrollberichte, neueste zuerst. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { publicControlReports } from "@/domain/audit/controls/public";
import { controlReportListSchema, controlReportResponseSchema } from "@/schemas/audit-controls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const { limit } = controlReportListSchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  return apiData(await publicControlReports(ctx.orgId, limit));
}, { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/AuditControl/reports",
    method: "GET",
    summary: "Kontrollberichte (Monatsberichte und von Hand festgehaltene Stände), neueste zuerst",
    scope: "read",
    request: { query: controlReportListSchema },
    response: apiDataResponseSchema(z.array(controlReportResponseSchema)),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
