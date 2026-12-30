// ── DATEV-Stapel aus dem Journal der Buchhaltung (Datei, kein Netzaufruf) ───────────────────
// Dieselben Zod-Schemas und Domainfunktionen wie REST (/api/v1/Accounting/DatevBatch). Perioden schliessen und wieder oeffnen
// sowie die Bestaetigung der Konten bleiben, wo sie sind (close_accounting_period, Oberflaeche).
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

import { serializeBatchMonth, serializeCreditorSettings, serializeDatevExport, serializeJournalBatchPlan } from "@/api/serializers/datev";
import { creditorSettings, saveCreditorSettings, setCreditorAccount } from "@/domain/accounting/datev/creditors";
import { buildReceiptPackage } from "@/domain/accounting/datev/receipts";
import { journalBatchStatus, planJournalBatch, runJournalBatch } from "@/domain/accounting/datev/run";
import { DatevExportError } from "@/domain/export/datev/errors";
import { readDatevExportFile } from "@/domain/export/datev/run";
import { rateLimit } from "@/lib/rate-limit";
import { creditorAccountSchema, journalBatchRequestSchema, journalBatchSettingsSchema, journalBatchStatusQuerySchema } from "@/schemas/accounting-datev";
import { MCP_ACTOR } from "../actor";
import type { McpToolsContext, Result } from "./context";
import { datevFail, resolveOutputDir } from "./datev";

const exportInput = journalBatchRequestSchema.extend({
  receipts: z.boolean().optional().describe("true: zusaetzlich das Belegpaket (ZIP mit den Belegdateien) schreiben."),
  outputDir: z.string().optional().describe("Zielverzeichnis (Default: <Projekt>/exports)"),
});

export function registerDatevJournalTools(server: McpServer, ctx: McpToolsContext): void {
  server.registerTool(
    "export_datev_journal",
    {
      title: "Monat aus dem Journal als DATEV-Stapel uebergeben",
      description:
        "Nur mit eingeschalteter Buchhaltung; ersetzt dann export_datev. Uebergibt einen geschlossenen Berliner Monat (JJJJ-MM) mit allen Buchungen des Journals samt Nachtraegen frueher uebergebener Monate als ZIP (Buchungsstapel, Debitoren, Kreditoren, Kontenbeschriftungen, Kontensummen, Protokoll; Datei, kein Netzaufruf) und schreibt sie nach outputDir. Jede Buchung wird nur einmal uebergeben, der Monat gilt danach als uebergeben. Erst mit dryRun=true pruefen: die Vorschau nennt alle Pruefungen und schreibt nichts. Vorerfassung, verbindlich ist die Buchführung der Kanzlei.",
      inputSchema: exportInput,
    },
    async (args): Promise<Result> => {
      try {
        const { outputDir, receipts, ...request } = exportInput.parse(args);
        const org = await ctx.requireOrg();
        rateLimit(`datev-export:${org.id}`, { limit: 10, windowMs: 60_000 });
        if (request.dryRun === true) return ctx.ok(JSON.stringify(serializeJournalBatchPlan(await planJournalBatch(org.id, request)), null, 2));
        const dir = resolveOutputDir(outputDir);
        const view = await runJournalBatch(org.id, request, MCP_ACTOR);
        const written: string[] = [];
        const write = (name: string, bytes: Buffer): void => {
          const target = path.join(dir, name);
          writeFileSync(target, bytes, { flag: "wx" });
          written.push(target);
        };
        let note = "";
        try {
          write(`datev-journal-${request.month}-${view.id.slice(0, 8)}.zip`, (await readDatevExportFile(org.id, view.id)).bytes);
          if (receipts === true) {
            const pack = await buildReceiptPackage(org.id, view.id).catch((e: unknown) => {
              if (e instanceof DatevExportError && e.code === "NOTHING_TO_EXPORT") return null;
              throw e;
            });
            if (pack) write(`datev-belege-${request.month}-${view.id.slice(0, 8)}.zip`, pack.bytes);
            note = pack ? `\n${pack.count} Belege im Belegpaket, ${pack.missing} fehlen (fehlende-belege.csv).` : "\nZu diesem Stapel gibt es keine Belege.";
          }
        } catch (writeError) {
          const reason = writeError instanceof Error ? writeError.message : "unbekannt";
          return ctx.fail(
            `Der Monat ist uebergeben und im Protokoll gespeichert (Id ${view.id}), eine Datei konnte aber nicht geschrieben werden: ${reason}. Bitte per GET /api/v1/DatevExport/${view.id}/file bzw. GET /api/v1/Accounting/DatevBatch/${view.id}/receipts herunterladen; nicht erneut uebergeben.`,
          );
        }
        return ctx.ok(`DATEV-Stapel geschrieben: ${written.join(", ")}${note}\n${JSON.stringify(serializeDatevExport(view), null, 2)}`);
      } catch (e) {
        return datevFail(ctx, e);
      }
    },
  );

  server.registerTool(
    "get_datev_journal_status",
    {
      title: "Uebergabestand an die Kanzlei lesen",
      description: "Liefert je Monat eines Jahres, ob er geschlossen oder an die Kanzlei uebergeben ist und wie viele Buchungen noch in keinem Export stehen, dazu die Kreditoren-Einstellungen. Nur lesend.",
      inputSchema: journalBatchStatusQuerySchema,
    },
    async (args): Promise<Result> => {
      try {
        const { year } = journalBatchStatusQuerySchema.parse(args);
        const org = await ctx.requireOrg();
        const [months, settings] = await Promise.all([journalBatchStatus(org.id, year), creditorSettings(org.id)]);
        return ctx.ok(JSON.stringify({ months: months.map(serializeBatchMonth), settings: serializeCreditorSettings(settings) }, null, 2));
      } catch (e) {
        return datevFail(ctx, e);
      }
    },
  );

  server.registerTool(
    "update_datev_journal_settings",
    {
      title: "Kreditoren im DATEV-Stapel einstellen",
      description: "Teil-Update: creditorMode (COLLECTIVE Sammelkreditor, PERSONAL eine Nummer je Lieferant) und collectiveCreditorAccount. Die Nummern sind mit der Kanzlei abzustimmen; uebrige Angaben aendert update_datev_settings.",
      inputSchema: journalBatchSettingsSchema,
    },
    async (args): Promise<Result> => {
      try {
        const input = journalBatchSettingsSchema.parse(args ?? {});
        const org = await ctx.requireOrg();
        return ctx.ok(JSON.stringify(serializeCreditorSettings(await saveCreditorSettings(org.id, input, MCP_ACTOR)), null, 2));
      } catch (e) {
        return datevFail(ctx, e);
      }
    },
  );

  server.registerTool(
    "set_datev_creditor_account",
    {
      title: "Kreditorennummer eines Lieferanten setzen",
      description: "Setzt oder loescht (account null) die Kreditorennummer eines Kontakts. Gesperrt, sobald eine Buchung des Lieferanten uebergeben ist; fehlende Nummern vergibt der Stapel im Modus PERSONAL selbst.",
      inputSchema: creditorAccountSchema,
    },
    async (args): Promise<Result> => {
      try {
        const input = creditorAccountSchema.parse(args);
        const org = await ctx.requireOrg();
        await setCreditorAccount(org.id, input.contactId, input.account, MCP_ACTOR);
        return ctx.ok(JSON.stringify(input, null, 2));
      } catch (e) {
        return datevFail(ctx, e);
      }
    },
  );
}
