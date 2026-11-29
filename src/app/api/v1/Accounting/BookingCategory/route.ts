/** GET /api/v1/Accounting/BookingCategory — Buchungskategorien (nur lesend, Cursor-Seiten). */
import { withApi } from "@/api/auth";
import { apiList } from "@/api/response";
import { apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { bookingCategorySchema, serializeBookingCategory } from "@/api/serializers/accounting";
import { listBookingCategories } from "@/domain/accounting/lists";
import { bookingCategoryListQuerySchema } from "@/schemas/accounting-lists";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const q = bookingCategoryListQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  const r = await listBookingCategories(ctx.orgId, q);
  return apiList(r.items.map(serializeBookingCategory), { total: r.total, limit: q.limit, offset: 0, nextCursor: r.nextCursor });
}, { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/BookingCategory",
    method: "GET",
    summary: "Buchungskategorien der Firma nach Schlüssel; Filter direction, includeArchived (Standard false); Seiten per limit und cursor",
    scope: "read",
    request: { query: bookingCategoryListQuerySchema },
    response: apiListResponseSchema(bookingCategorySchema, { sync: true }),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
