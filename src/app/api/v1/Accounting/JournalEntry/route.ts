/** GET /api/v1/Accounting/JournalEntry — Journal (neueste zuerst) nach Jahr, Monat und Herkunft, Cursor-Seiten. Nur lesend. */
import { withApi } from "@/api/auth";
import { apiList } from "@/api/response";
import { apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { journalEntrySchema, serializeJournalEntry } from "@/api/serializers/accounting";
import { listJournalEntries } from "@/domain/accounting/journal/read";
import { journalListQuerySchema } from "@/schemas/accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const q = journalListQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  const r = await listJournalEntries(ctx.orgId, q);
  return apiList(r.items.map(serializeJournalEntry), { total: r.total, limit: q.limit, offset: 0, nextCursor: r.nextCursor });
}, { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/JournalEntry",
    method: "GET",
    summary: "Journalbuchungen mit Zeilen (Konto, Seite, Betrag in Cent, Steuerschlüssel, Kennzahl) und Herkunftsverweis, neueste zuerst; Filter year, month (nur mit year, Berliner Monat), origin; Seiten per limit und cursor (nextCursor der Vorseite)",
    scope: "read",
    request: { query: journalListQuerySchema },
    response: apiListResponseSchema(journalEntrySchema, { sync: true }),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
