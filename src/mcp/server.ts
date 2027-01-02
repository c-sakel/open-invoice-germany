#!/usr/bin/env node
/**
 * OpenInvoice Germany — MCP-Server.
 *
 * Macht die Rechnungssoftware per natürlicher Sprache steuerbar (jeder MCP-fähige
 * KI-Assistent). Die Tools setzen auf den GoBD-/EN-16931-gehärteten Domain-Kern
 * auf — das Festschreiben erzwingt die § 14-Pflichtangaben, festgeschriebene
 * Rechnungen sind unveränderbar. Keine Cloud, alles lokal.
 *
 * Start: npm run mcp   (oder ueber die MCP-Konfiguration des Clients, siehe docs/MCP.md)
 *
 * Phase 9, Task 1: Aufteilung der frueher ~2700 Zeilen langen Tool-Registrierung in
 * Bereichs-Module unter src/mcp/tools/*.ts (register<Bereich>Tools(server, ctx)); alle Module stehen in tools/index.ts
 * und dienen auch dem Zugang ueber HTTP (src/mcp/http). `server` bleibt hier exportiert (bestehende
 * Integrationstests greifen ueber server["_registeredTools"][name].handler zu),
 * ebenso `buildSimpleLines` (jetzt aus ./tools/context re-exportiert). `mcpContext`
 * ist zusaetzlich exportiert, damit Tests send_email einen Test-MailProvider injizieren
 * koennen (mcpContext.mailProvider = fakeProvider), ohne echtes SMTP/Mailcow zu brauchen.
 */
import "./bootstrap";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { INSTRUCTIONS } from "./instructions";
import { createDefaultContext, buildSimpleLines } from "./tools/context";
import { registerAllTools } from "./tools";

// Exportiert fuer Integrationstests (test/integration/mcp-*.test.ts): erlaubt,
// registrierte Tool-Handler direkt aufzurufen, ohne einen Stdio-Transport zu starten.
export const server = new McpServer({ name: "open-invoice-germany", version: "1.7.1" }, { instructions: INSTRUCTIONS });

// Re-Export fuer bestehende Tests (test/integration/mcp-server.test.ts importiert
// buildSimpleLines direkt aus "@/mcp/server").
export { buildSimpleLines };

// Exportiert fuer Tests: send_email liest ctx.mailProvider bei JEDEM Aufruf frisch (kein
// destructuring beim Registrieren) — ein Test kann also vor dem Aufruf
// mcpContext.mailProvider setzen, ohne den Server neu aufzubauen.
export const mcpContext = createDefaultContext();

registerAllTools(server, mcpContext);

// ── Start ─────────────────────────────────────────────────────────────────────
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr, damit stdout dem JSON-RPC vorbehalten bleibt
  console.error("[open-invoice-germany] MCP-Server bereit (stdio).");
}

// Nur starten, wenn direkt ausgeführt (nicht beim Import in Unit-Tests).
const isEntrypoint = process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`;
if (isEntrypoint) {
  main().catch((e) => {
    console.error("[open-invoice-germany] Fehler:", e);
    process.exit(1);
  });
}
