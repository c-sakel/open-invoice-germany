/** GET /api/v1/Accounting/Period?year= — zwölf Monate eines Jahres mit Status und Zählern (nur lesend). */
import { withApi } from "@/api/auth";
import { apiList } from "@/api/response";
import type { RouteSpec } from "@/api/spec";
import { readPeriods } from "@/api/accounting-actions";
import { accountingPeriodSchema } from "@/api/serializers/accounting-incoming";
import { periodListQuerySchema } from "@/schemas/accounting-api";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const items = await readPeriods(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams));
  return apiList(items, { total: items.length, limit: items.length, offset: 0 });
}, { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/Period",
    method: "GET",
    summary: "Die zwölf Monate eines Jahres (year, 2000 bis 2999) mit Status OPEN/CLOSED, Übergabe, Nachtrag und Zählern offener und blockierter Aufgaben sowie ungebuchter Belege, offener Bankumsätze und fehlender Belege (Hinweise). Wiederöffnen und Übergabe gibt es nur in der Oberfläche",
    scope: "read",
    request: { query: periodListQuerySchema },
    response: z.object({ data: z.array(accountingPeriodSchema), total: z.number().int(), limit: z.number().int(), offset: z.number().int() }),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
