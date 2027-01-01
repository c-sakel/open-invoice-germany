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
 * Bereichs-Module unter src/mcp/tools/*.ts (register<Bereich>Tools(server, ctx)) —
 * reiner Move, Verhalten identisch. `server` bleibt hier exportiert (bestehende
 * Integrationstests greifen ueber server["_registeredTools"][name].handler zu),
 * ebenso `buildSimpleLines` (jetzt aus ./tools/context re-exportiert). `mcpContext`
 * ist zusaetzlich exportiert, damit Tests send_email einen Test-MailProvider injizieren
 * koennen (mcpContext.mailProvider = fakeProvider), ohne echtes SMTP/Mailcow zu brauchen.
 */
import "./bootstrap";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createDefaultContext, buildSimpleLines } from "./tools/context";
import { registerSystemTools } from "./tools/system";
import { registerCustomerTools } from "./tools/customers";
import { registerProductTools } from "./tools/products";
import { registerInvoiceTools } from "./tools/invoices";
import { registerDocumentTools } from "./tools/documents";
import { registerPaymentTools } from "./tools/payments";
import { registerDunningTools } from "./tools/dunning";
import { registerEmailTools } from "./tools/email";
import { registerAttachmentTools } from "./tools/attachments";
import { registerSettingsTools } from "./tools/settings";
import { registerRecurringTools } from "./tools/recurring";
import { registerSchedulerTools } from "./tools/scheduler";
import { registerApiKeyTools } from "./tools/api-keys";
import { registerWebhookTools } from "./tools/webhooks";
import { registerTemplateTools } from "./tools/templates";
import { registerTagTools } from "./tools/tags";
import { registerProjectTools } from "./tools/projects";
import { registerLayoutDesignTools } from "./tools/layout-design";
import { registerAuditTools } from "./tools/audit";
import { registerFxTools } from "./tools/fx";
import { registerOssTools } from "./tools/oss";
import { registerSmallBusinessTools } from "./tools/small-business";
import { registerPortalTools } from "./tools/portal";
import { registerOnlinePaymentTools } from "./tools/online-payment";
import { registerPostalTools } from "./tools/postal";
import { registerCsvTools } from "./tools/csv";
import { registerBankTools } from "./tools/bank";
import { registerIncomingTools } from "./tools/incoming";
import { registerMailboxTools } from "./tools/mailbox";
import { registerBankFetchTools } from "./tools/bank-fetch";
import { registerPaymentRuleTools } from "./tools/payment-rules";
import { registerDatevTools } from "./tools/datev";
import { registerDatevJournalTools } from "./tools/datev-journal";
import { registerAccountingTools } from "./tools/accounting";
import { registerAccountingWriteTools } from "./tools/accounting-write";
import { registerBankAccountingTools } from "./tools/bank-accounting";
import { registerAccountingReportTools } from "./tools/accounting-report";

// Exportiert fuer Integrationstests (test/integration/mcp-*.test.ts): erlaubt,
// registrierte Tool-Handler direkt aufzurufen, ohne einen Stdio-Transport zu starten.
export const server = new McpServer({ name: "open-invoice-germany", version: "1.4.0" });

// Re-Export fuer bestehende Tests (test/integration/mcp-server.test.ts importiert
// buildSimpleLines direkt aus "@/mcp/server").
export { buildSimpleLines };

// Exportiert fuer Tests: send_email liest ctx.mailProvider bei JEDEM Aufruf frisch (kein
// destructuring beim Registrieren) — ein Test kann also vor dem Aufruf
// mcpContext.mailProvider setzen, ohne den Server neu aufzubauen.
export const mcpContext = createDefaultContext();

registerSystemTools(server, mcpContext);
registerCustomerTools(server, mcpContext);
registerProductTools(server, mcpContext);
registerInvoiceTools(server, mcpContext);
registerDocumentTools(server, mcpContext);
registerPaymentTools(server, mcpContext);
registerDunningTools(server, mcpContext);
registerEmailTools(server, mcpContext);
registerAttachmentTools(server, mcpContext);
registerSettingsTools(server, mcpContext);
registerRecurringTools(server, mcpContext);
registerSchedulerTools(server, mcpContext);
registerApiKeyTools(server, mcpContext);
registerWebhookTools(server, mcpContext);
registerTemplateTools(server, mcpContext);
registerTagTools(server, mcpContext);
registerProjectTools(server, mcpContext);
registerLayoutDesignTools(server, mcpContext);
registerAuditTools(server, mcpContext);
registerFxTools(server, mcpContext);
registerOssTools(server, mcpContext);
registerSmallBusinessTools(server, mcpContext);
registerPostalTools(server, mcpContext);
registerPortalTools(server, mcpContext);
registerOnlinePaymentTools(server, mcpContext);
registerCsvTools(server, mcpContext);
registerBankTools(server, mcpContext);
registerIncomingTools(server, mcpContext);
registerMailboxTools(server, mcpContext);
registerBankFetchTools(server, mcpContext);
registerPaymentRuleTools(server, mcpContext);
registerDatevTools(server, mcpContext);
registerDatevJournalTools(server, mcpContext);
registerAccountingTools(server, mcpContext);
registerAccountingWriteTools(server, mcpContext);
registerBankAccountingTools(server, mcpContext);
registerAccountingReportTools(server, mcpContext);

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
