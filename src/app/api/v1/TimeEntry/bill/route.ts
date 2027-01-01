/** POST /api/v1/TimeEntry/bill: offene Zeiten eines Kunden oder Projekts auf einen Rechnungsentwurf setzen. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { billOpenTimes } from "@/domain/time/bill";
import { timeBillSchema } from "@/schemas/time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi(async (_req, ctx) => apiData(await billOpenTimes(ctx.orgId, timeBillSchema.parse(ctx.body), ctx.actor), 201), { scope: "write" });

export const spec = {
  bill: {
    path: "/api/v1/TimeEntry/bill",
    method: "POST",
    summary: "Offene Zeiten auf einen Rechnungsentwurf setzen",
    scope: "write",
    request: { body: timeBillSchema },
    response: apiDataResponseSchema(z.object({ invoiceId: z.string(), count: z.number().int().describe("Anzahl der Zeiten"), reportAttached: z.boolean().describe("Stundennachweis hängt an der Rechnung") })),
    errors: [400, 401, 403, 404, 409, 429],
  },
} satisfies Record<string, RouteSpec>;
