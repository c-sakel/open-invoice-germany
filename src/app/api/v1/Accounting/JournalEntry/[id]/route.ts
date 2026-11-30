/** GET /api/v1/Accounting/JournalEntry/{id} — eine Buchung mit Zeilen; fremde oder unbekannte Id -> 404. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { journalEntrySchema, serializeJournalEntry } from "@/api/serializers/accounting";
import { getJournalEntry } from "@/domain/accounting/journal/read";
import { NotFoundError } from "@/domain/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => {
  const entry = await getJournalEntry(ctx.orgId, ctx.params.id);
  if (!entry) throw new NotFoundError("Buchung nicht gefunden.");
  return apiData(serializeJournalEntry(entry));
}, { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/JournalEntry/{id}",
    method: "GET",
    summary: "Eine Journalbuchung mit Zeilen",
    scope: "read",
    response: apiDataResponseSchema(journalEntrySchema),
    errors: [401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
