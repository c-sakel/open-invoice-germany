/**
 * GET /api/v1/Report/ossReturn: OSS-Meldung eines Quartals (EU-Regelung, § 18j UStG) aus den Rechnungen. Rein lesend und ohne
 * eingeschaltete Buchhaltung nutzbar; die Rechnung liegt in `getOssReport` (src/domain/oss/report.ts), identisch fuer MCP.
 */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { ossReturnQuerySchema, ossReturnSchema } from "@/api/serializers/oss";
import { NotFoundError } from "@/domain/errors";
import { getOssReport, OSS_RETURN_MISSING } from "@/domain/oss/report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const { searchParams } = new URL(req.url);
  const query = ossReturnQuerySchema.parse(Object.fromEntries(searchParams));
  const report = await getOssReport(ctx.orgId, query);
  if (report === null) throw new NotFoundError(OSS_RETURN_MISSING);
  return apiData(report);
}, { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Report/ossReturn",
    method: "GET",
    summary: "OSS-Meldung eines Quartals (Umsaetze je Land und Steuersatz, Berichtigungen, Frist); 404 ohne eingestellten One-Stop-Shop",
    scope: "read",
    request: { query: ossReturnQuerySchema },
    response: apiDataResponseSchema(ossReturnSchema),
    errors: [400, 401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
