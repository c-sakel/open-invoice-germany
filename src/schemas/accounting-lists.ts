/**
 * Abfrage-Schemas der lesenden Buchhaltungsressourcen (Konten, Kategorien, Buchungsaufgaben).
 * Dieselben Schemas pruefen REST-Query und MCP-Eingabe.
 */
import { z } from "zod";
import { CATEGORY_DIRECTIONS, LEDGER_KINDS, POSTING_TASK_ORIGINS, POSTING_TASK_STATUSES } from "@/schemas/accounting";

const LIMIT_MESSAGE = "limit: ganze Zahl von 1 bis 200";
const limit = z.coerce.number(LIMIT_MESSAGE).int(LIMIT_MESSAGE).min(1, LIMIT_MESSAGE).max(200, LIMIT_MESSAGE);
const cursor = z.string("cursor: Text bis 200 Zeichen").min(1, "cursor: Text bis 200 Zeichen").max(200, "cursor: Text bis 200 Zeichen");

/** "true"/"false" aus der Query und echte Booleans (MCP); alles andere wird abgelehnt. */
const flag = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1")], "Wert: true oder false");

export const ledgerAccountListQuerySchema = z.object({
  kind: z.enum(LEDGER_KINDS).optional(),
  includeArchived: flag.default(false),
  limit: limit.default(100),
  cursor: cursor.optional(),
});
export type LedgerAccountListQuery = z.infer<typeof ledgerAccountListQuerySchema>;

export const bookingCategoryListQuerySchema = z.object({
  direction: z.enum(CATEGORY_DIRECTIONS).optional(),
  includeArchived: flag.default(false),
  limit: limit.default(100),
  cursor: cursor.optional(),
});
export type BookingCategoryListQuery = z.infer<typeof bookingCategoryListQuerySchema>;

export const postingTaskListQuerySchema = z.object({
  status: z.enum(POSTING_TASK_STATUSES).optional(),
  origin: z.enum(POSTING_TASK_ORIGINS).optional(),
  limit: limit.default(50),
  cursor: cursor.optional(),
});
export type PostingTaskListQuery = z.infer<typeof postingTaskListQuerySchema>;

export const journalEntryIdSchema = z.string("Id: Text bis 200 Zeichen").min(1, "Id: Text bis 200 Zeichen").max(200, "Id: Text bis 200 Zeichen");
