/** GET /api/v1/ProcedureDocumentation: Stand und freigegebene Fassungen der Verfahrensdokumentation. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { procedureDocOverview } from "@/domain/procedure-doc/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (_req, ctx) => apiData(await procedureDocOverview(ctx.orgId)), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/ProcedureDocumentation",
    method: "GET",
    summary: "Stand und freigegebene Fassungen der Verfahrensdokumentation (neueste zuerst)",
    scope: "read",
    response: apiDataResponseSchema(
      z.object({
        state: z.enum(["none", "draft", "approved", "outdated"]).describe("none = nicht begonnen, draft = begonnen, approved = gültige Fassung, outdated = seitdem hat sich etwas geändert"),
        version: z.number().int().nullable(),
        approvedAt: z.string().nullable(),
        openAnswers: z.number().int(),
        changes: z.array(z.string()),
        versions: z.array(
          z.object({
            version: z.number().int(),
            validFrom: z.string(),
            validUntil: z.string().nullable(),
            approvedAt: z.string(),
            approvedBy: z.string(),
            reason: z.string(),
            programVersion: z.string(),
            openAnswers: z.number().int(),
            changes: z.array(z.string()),
            sha256: z.string(),
            size: z.number().int(),
          }),
        ),
      }),
    ),
    errors: [401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
