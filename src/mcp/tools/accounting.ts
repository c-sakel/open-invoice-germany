// ── Buchhaltung (lesend) ─────────────────────────────────────────────────────────────────────
// Dieselben Zod-Schemas und Domainfunktionen wie REST (/api/v1/Accounting/*). Einrichtung, Einschalten und Nachbuchen
// gibt es bewusst nur in der Oberflaeche (Bestaetigungen), nicht als Tool. Buchen, Klaeren und Perioden schliessen
// stehen in accounting-write.ts.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  serializeAccountingStatus,
  serializeBookingCategory,
  serializeJournalEntry,
  serializeLedgerAccount,
  serializePostingTask,
} from "@/api/serializers/accounting";
import { AccountingError } from "@/domain/accounting/errors";
import { NotFoundError } from "@/domain/errors";
import { getJournalEntry, listJournalEntries } from "@/domain/accounting/journal/read";
import { listBookingCategories, listLedgerAccounts, listPostingTasks } from "@/domain/accounting/lists";
import { getAccountingStatus } from "@/domain/accounting/settings";
import { getTimeliness } from "@/domain/accounting/timeliness";
import { journalListQuerySchema } from "@/schemas/accounting";
import {
  bookingCategoryListQuerySchema,
  journalEntryIdSchema,
  ledgerAccountListQuerySchema,
  postingTaskListQuerySchema,
} from "@/schemas/accounting-lists";
import type { McpToolsContext, Result } from "./context";

export function accountingFail(ctx: McpToolsContext, e: unknown): Result {
  if (e instanceof NotFoundError) return ctx.fail(e.message);
  if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
  if (e instanceof AccountingError) return ctx.fail(`${e.message} (${e.code})`);
  return ctx.failUnknown(e);
}

const idInput = z.object({ id: journalEntryIdSchema });

export function registerAccountingTools(server: McpServer, ctx: McpToolsContext): void {
  server.registerTool(
    "get_accounting_status",
    {
      title: "Buchhaltungsstatus lesen",
      description:
        "Liefert den Stand der Buchhaltung: eingerichtet, eingeschaltet, Kontenrahmen, Buchführungsbeginn, Geschäftsjahre (Versteuerungsart, Vollständigkeit), Anzahl fehlender Konten und Zähler der Buchungsaufgaben je Status. Nur lesend; Einrichten, Einschalten und Nachbuchen gibt es nur in der Oberfläche.",
      inputSchema: {},
    },
    async (): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        return ctx.ok(JSON.stringify(serializeAccountingStatus(await getAccountingStatus(org.id), await getTimeliness(org.id, { now: new Date() })), null, 2));
      } catch (e) {
        return accountingFail(ctx, e);
      }
    },
  );

  server.registerTool(
    "list_journal_entries",
    {
      title: "Journalbuchungen auflisten",
      description:
        "Listet Journalbuchungen (neueste zuerst) mit Zeilen (Konto, Seite D/C, Betrag in Cent, Steuerschlüssel, Kennzahl) und Herkunftsverweis. Filter year (2000-2999), month (1-12, nur mit year, Berliner Monat), origin; limit (Standard 50, max. 200) und cursor (nextCursor der Vorseite).",
      inputSchema: journalListQuerySchema.shape,
    },
    async (args): Promise<Result> => {
      try {
        const q = journalListQuerySchema.parse(args ?? {});
        const org = await ctx.requireOrg();
        const r = await listJournalEntries(org.id, q);
        return ctx.ok(JSON.stringify({ items: r.items.map(serializeJournalEntry), total: r.total, limit: q.limit, nextCursor: r.nextCursor }, null, 2));
      } catch (e) {
        return accountingFail(ctx, e);
      }
    },
  );

  server.registerTool(
    "get_journal_entry",
    {
      title: "Journalbuchung lesen",
      description: "Liefert eine Journalbuchung mit allen Zeilen, Herkunftsverweis und Stornoverweisen.",
      inputSchema: idInput.shape,
    },
    async (args): Promise<Result> => {
      try {
        const { id } = idInput.parse(args);
        const org = await ctx.requireOrg();
        const entry = await getJournalEntry(org.id, id);
        if (!entry) return ctx.fail("Buchung nicht gefunden.");
        return ctx.ok(JSON.stringify(serializeJournalEntry(entry), null, 2));
      } catch (e) {
        return accountingFail(ctx, e);
      }
    },
  );

  server.registerTool(
    "list_ledger_accounts",
    {
      title: "Sachkonten auflisten",
      description: "Listet die Sachkonten der Firma nach Kontonummer. Filter kind, includeArchived (Standard false); limit (Standard 100, max. 200) und cursor.",
      inputSchema: ledgerAccountListQuerySchema.shape,
    },
    async (args): Promise<Result> => {
      try {
        const q = ledgerAccountListQuerySchema.parse(args ?? {});
        const org = await ctx.requireOrg();
        const r = await listLedgerAccounts(org.id, q);
        return ctx.ok(JSON.stringify({ items: r.items.map(serializeLedgerAccount), total: r.total, limit: q.limit, nextCursor: r.nextCursor }, null, 2));
      } catch (e) {
        return accountingFail(ctx, e);
      }
    },
  );

  server.registerTool(
    "list_booking_categories",
    {
      title: "Buchungskategorien auflisten",
      description: "Listet die Buchungskategorien der Firma (Richtung, Konto, Steuerschlüssel, abzugsfähiger Anteil). Filter direction, includeArchived (Standard false); limit (Standard 100, max. 200) und cursor.",
      inputSchema: bookingCategoryListQuerySchema.shape,
    },
    async (args): Promise<Result> => {
      try {
        const q = bookingCategoryListQuerySchema.parse(args ?? {});
        const org = await ctx.requireOrg();
        const r = await listBookingCategories(org.id, q);
        return ctx.ok(JSON.stringify({ items: r.items.map(serializeBookingCategory), total: r.total, limit: q.limit, nextCursor: r.nextCursor }, null, 2));
      } catch (e) {
        return accountingFail(ctx, e);
      }
    },
  );

  server.registerTool(
    "list_posting_tasks",
    {
      title: "Buchungsaufgaben auflisten",
      description:
        "Listet Buchungsaufgaben (Rechnung oder Zahlung zu Journalbuchung), neueste zuerst. Filter status (PENDING, POSTED, BLOCKED, SKIPPED), origin; blockierte oder übersprungene Aufgaben tragen reasonCode und einen festen Grundtext. limit (Standard 50, max. 200) und cursor.",
      inputSchema: postingTaskListQuerySchema.shape,
    },
    async (args): Promise<Result> => {
      try {
        const q = postingTaskListQuerySchema.parse(args ?? {});
        const org = await ctx.requireOrg();
        const r = await listPostingTasks(org.id, q);
        return ctx.ok(JSON.stringify({ items: r.items.map(serializePostingTask), total: r.total, limit: q.limit, nextCursor: r.nextCursor }, null, 2));
      } catch (e) {
        return accountingFail(ctx, e);
      }
    },
  );
}
