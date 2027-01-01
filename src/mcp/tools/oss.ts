// ── OSS-Schwelle (Phase 16e, § 3c Abs. 4 UStG) ───────────────────────────────────────────────
// Dieselben Schema- und Domain-Funktionen wie GET /api/v1/Report/oss und Report/ossReturn — keine zweite Validierung.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { ossThreshold } from "@/domain/reporting/oss";
import { getOssReport, OSS_RETURN_MISSING } from "@/domain/oss/report";
import { ossQuerySchema, ossReturnQuerySchema } from "@/schemas/oss";
import { ToolError, type McpToolsContext, type Result } from "./context";
import { berlinYear } from "@/lib/berlin-time";

export function registerOssTools(server: McpServer, ctx: McpToolsContext): void {
  server.registerTool(
    "get_oss_threshold",
    {
      title: "OSS-Schwelle auswerten",
      description:
        "Liefert den EU-B2C-Netto-Umsatz (Käufer in EU-Land außer DE ohne USt-IdNr., in EUR) des Jahres und des Vorjahres gegen die Schwelle von 10.000 EUR (§ 3c Abs. 4 UStG): level OK | WARN | EXCEEDED, Summen je Land, Zählmodus (ALL_EU_B2C | BY_PRODUCT) und skippedWithoutEur (Altbelege ohne EUR-Betrag). year optional (Standard: aktuelles Jahr). Hinweis zur Orientierung, keine steuerliche Beratung.",
      inputSchema: ossQuerySchema.shape,
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const query: z.output<typeof ossQuerySchema> = args;
        return ctx.ok(JSON.stringify(await ossThreshold(org.id, query.year ?? berlinYear(new Date())), null, 2));
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  server.registerTool(
    "get_oss_return",
    {
      title: "OSS-Meldung eines Quartals",
      description:
        "Liefert die OSS-Meldung (EU-Regelung, § 18j UStG) eines Quartals aus Rechnungen und sonstigen Einnahmen: rows je Land, Art (SERVICE | GOODS) und Steuersatz (Basispunkte, 2550 = 25,5 %) mit Netto und Steuer in Cent, corrections (Berichtigungen früherer Quartale je Zeitraum und Land), payableCents, Frist dueOn, undecided (Rechnungen mit 19 % oder 7 %, zu denen noch eine Antwort fehlt) und notices. Sendet nichts an das BZSt. Nur mit eingestelltem One-Stop-Shop. Hinweis zur Orientierung, keine steuerliche Beratung.",
      inputSchema: ossReturnQuerySchema.shape,
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const query: z.output<typeof ossReturnQuerySchema> = args;
        const report = await getOssReport(org.id, query);
        return report === null ? ctx.fail(OSS_RETURN_MISSING) : ctx.ok(JSON.stringify(report, null, 2));
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );
}
