/** GET /api/v1/Accounting/LedgerAccount — Sachkonten (nur lesend, Cursor-Seiten). */
import { withApi } from "@/api/auth";
import { apiList } from "@/api/response";
import { apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { ledgerAccountSchema, serializeLedgerAccount } from "@/api/serializers/accounting";
import { listLedgerAccounts } from "@/domain/accounting/lists";
import { ledgerAccountListQuerySchema } from "@/schemas/accounting-lists";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const q = ledgerAccountListQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  const r = await listLedgerAccounts(ctx.orgId, q);
  return apiList(r.items.map(serializeLedgerAccount), { total: r.total, limit: q.limit, offset: 0, nextCursor: r.nextCursor });
}, { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/LedgerAccount",
    method: "GET",
    summary: "Sachkonten der Firma nach Kontonummer; Filter kind, includeArchived (Standard false); Seiten per limit und cursor",
    scope: "read",
    request: { query: ledgerAccountListQuerySchema },
    response: apiListResponseSchema(ledgerAccountSchema, { sync: true }),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
