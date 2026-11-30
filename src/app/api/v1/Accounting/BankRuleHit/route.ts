/** GET /api/v1/Accounting/BankRuleHit — Trefferprotokoll der Bankregeln (neueste zuerst). Nur lesend. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiList } from "@/api/response";
import type { RouteSpec } from "@/api/spec";
import { readRuleHits } from "@/api/bank-accounting-actions";
import { bankRuleHitSchema } from "@/api/serializers/bank-accounting";
import { bankRuleHitQuerySchema } from "@/schemas/bank-accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const items = await readRuleHits(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams));
  return apiList(items, { total: items.length, limit: items.length, offset: 0 });
}, { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/BankRuleHit",
    method: "GET",
    summary: "Trefferprotokoll der Bankregeln (neueste zuerst, limit 1 bis 200, Standard 100), optional je ruleId oder transactionId. Ergebnis SUGGESTED, AUTO_BOOKED oder AUTO_SKIPPED mit festem reasonCode",
    scope: "read",
    request: { query: bankRuleHitQuerySchema },
    response: z.object({ data: z.array(bankRuleHitSchema), total: z.number().int(), limit: z.number().int(), offset: z.number().int() }),
    errors: [400, 401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
