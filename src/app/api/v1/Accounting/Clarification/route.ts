/** GET /api/v1/Accounting/Clarification — offene und blockierte Buchungsaufgaben zur Klärung mit festen Grundtexten und möglichen Aktionen (nur lesend). */
import { withApi } from "@/api/auth";
import { apiList } from "@/api/response";
import type { RouteSpec } from "@/api/spec";
import { readClarifications } from "@/api/accounting-actions";
import { clarificationCountsSchema, clarificationSchema } from "@/api/serializers/accounting-incoming";
import { clarifyListQuerySchema } from "@/domain/accounting/clarify";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const r = await readClarifications(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams));
  return apiList(r.items, { total: r.total, limit: r.limit, offset: 0, nextCursor: r.nextCursor }, 200, { counts: r.counts });
}, { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/Clarification",
    method: "GET",
    summary: "Buchungsaufgaben zur Klärung (PENDING und BLOCKED), älteste zuerst; Filter status, reason; Seiten per limit und cursor. counts zählt alle offenen und blockierten Aufgaben der Firma",
    scope: "read",
    request: { query: clarifyListQuerySchema },
    response: z.object({ data: z.array(clarificationSchema), total: z.number().int(), limit: z.number().int(), offset: z.number().int(), nextCursor: z.string().nullable(), counts: clarificationCountsSchema }),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
