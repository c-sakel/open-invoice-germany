// ── API-Schluessel (Phase 10, Task 1) ─────────────────────────────────────────
import { z } from "zod";
import { MCP_ACTOR } from "../actor";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { createApiKey } from "@/domain/api-key/create";
import { revokeApiKey } from "@/domain/api-key/revoke";
import { listApiKeys } from "@/domain/api-key/list";
import { NotFoundError } from "@/domain/errors";
import { apiKeyScopeSchema } from "@/schemas";
import type { McpToolsContext, Result } from "./context";

export function registerApiKeyTools(server: McpServer, ctx: McpToolsContext): void {
  server.registerTool(
    "create_api_key",
    {
      title: "API-Schlüssel erzeugen",
      description:
        "Erzeugt einen neuen API-Schlüssel für /api/v1 (Phase 10). Das Klartext-Token wird NUR in dieser Antwort angezeigt — danach ist es nicht mehr abrufbar, nur der Präfix bleibt sichtbar (list_api_keys).",
      inputSchema: {
        name: z.string().min(1).max(80),
        scopes: z.array(apiKeyScopeSchema).min(1).describe("read/write/send/admin — mindestens einer"),
        expiresAt: z.string().datetime().optional().describe("ISO-8601, optional — ohne Angabe läuft der Schlüssel nie ab"),
      },
    },
    async ({ name, scopes, expiresAt }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const key = await createApiKey(org.id, { name, scopes, expiresAt: expiresAt ?? null }, MCP_ACTOR);
        return ctx.ok(
          `API-Schlüssel "${key.name}" erzeugt (Scopes: ${key.scopes.join(", ")}). Token (nur jetzt sichtbar): ${key.token}`,
        );
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        return ctx.failUnknown(e);
      }
    },
  );

  server.registerTool(
    "revoke_api_key",
    {
      title: "API-Schlüssel widerrufen",
      description: "Widerruft einen API-Schlüssel unwiderruflich (id aus list_api_keys). Bereits widerrufene Schlüssel bleiben unverändert (idempotent).",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        await revokeApiKey(org.id, id, MCP_ACTOR);
        return ctx.ok(`API-Schlüssel "${id}" widerrufen.`);
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  server.registerTool(
    "list_api_keys",
    {
      title: "API-Schlüssel auflisten",
      description: "Listet alle API-Schlüssel der Organisation (Name, Präfix, Scopes, zuletzt genutzt, Ablauf, Widerruf) — NIE das Klartext-Token.",
      inputSchema: {},
    },
    async (): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const { rows: keys } = await listApiKeys(org.id, { limit: 1000, offset: 0 });
        return ctx.ok(JSON.stringify(keys, null, 2));
      } catch (e) {
        return ctx.failUnknown(e);
      }
    },
  );
}
