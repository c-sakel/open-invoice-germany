/** GET /api/v1/Accounting/PostingTask — Buchungsaufgaben (nur lesend, Cursor-Seiten). */
import { withApi } from "@/api/auth";
import { apiList } from "@/api/response";
import { apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { postingTaskSchema, serializePostingTask } from "@/api/serializers/accounting";
import { listPostingTasks } from "@/domain/accounting/lists";
import { postingTaskListQuerySchema } from "@/schemas/accounting-lists";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const q = postingTaskListQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  const r = await listPostingTasks(ctx.orgId, q);
  return apiList(r.items.map(serializePostingTask), { total: r.total, limit: q.limit, offset: 0, nextCursor: r.nextCursor });
}, { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/PostingTask",
    method: "GET",
    summary: "Buchungsaufgaben (Rechnung/Zahlung zu Journal), neueste zuerst; Filter status (PENDING, POSTED, BLOCKED, SKIPPED), origin; BLOCKED und SKIPPED tragen reasonCode und reasonText (fester Text); Seiten per limit und cursor",
    scope: "read",
    request: { query: postingTaskListQuerySchema },
    response: apiListResponseSchema(postingTaskSchema, { sync: true }),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
