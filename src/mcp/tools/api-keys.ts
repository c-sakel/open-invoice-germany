// ── API-Schluessel (Phase 10, Task 1) ─────────────────────────────────────────
import { z } from "zod";
import { MCP_ACTOR } from "../actor";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { createApiKey } from "@/domain/api-key/create";
import { revokeApiKey } from "@/domain/api-key/revoke";
import { rotateApiKey, updateApiKey } from "@/domain/api-key/update";
import { listApiKeys } from "@/domain/api-key/list";
import { InvalidOperationError, NotFoundError, ValidationError } from "@/domain/errors";
import { AREAS, LEVELS } from "@/lib/auth/areas";
import { apiKeyScopeSchema } from "@/schemas";
import type { McpToolsContext, Result } from "./context";

const rightsInput = z
  .partialRecord(z.enum(AREAS), z.enum(LEVELS))
  .nullable()
  .optional()
  .describe("Stufe je Arbeitsbereich (NONE | READ | WRITE), nicht genannte Bereiche sind gesperrt; null = alle Bereiche. Nicht zusammen mit admin.");
const ipsInput = z.array(z.string()).nullable().optional().describe("Erlaubte Absenderadressen, z. B. 203.0.113.7 oder 203.0.113.0/24; null = von überall");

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
        rights: rightsInput,
        allowedIps: ipsInput,
      },
    },
    async ({ name, scopes, expiresAt, rights, allowedIps }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const key = await createApiKey(org.id, { name, scopes, expiresAt: expiresAt ?? null, rights, allowedIps }, MCP_ACTOR);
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
    "update_api_key",
    {
      title: "API-Schlüssel ändern",
      description: "Ändert Name, Scopes, Bereiche, erlaubte Adressen oder Ablauf eines API-Schlüssels (id aus list_api_keys). Nur genannte Felder ändern sich, null hebt die jeweilige Einschränkung auf.",
      inputSchema: {
        id: z.string().min(1),
        name: z.string().min(1).max(80).optional(),
        scopes: z.array(apiKeyScopeSchema).min(1).optional(),
        expiresAt: z.string().datetime().nullable().optional().describe("ISO-8601; null = kein Ablauf"),
        rights: rightsInput,
        allowedIps: ipsInput,
      },
    },
    async ({ id, ...input }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        return ctx.ok(JSON.stringify(await updateApiKey(org.id, id, input, MCP_ACTOR), null, 2));
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof NotFoundError || e instanceof InvalidOperationError || e instanceof ValidationError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  server.registerTool(
    "rotate_api_key",
    {
      title: "API-Schlüssel erneuern",
      description:
        "Erzeugt einen neuen API-Schlüssel mit denselben Rechten; der alte gilt noch graceHours Stunden (0 = sofort widerrufen). Das neue Klartext-Token steht NUR in dieser Antwort. Jeder Schlüssel lässt sich einmal erneuern.",
      inputSchema: { id: z.string().min(1), graceHours: z.number().int().min(0).max(720).default(24).describe("Übergangszeit in Stunden, 0 bis 720") },
    },
    async ({ id, graceHours }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const { key, oldValidUntil } = await rotateApiKey(org.id, id, { graceHours }, MCP_ACTOR);
        return ctx.ok(`API-Schlüssel "${key.name}" erneuert. Neues Token (nur jetzt sichtbar): ${key.token}. ${oldValidUntil ? `Der alte Schlüssel gilt noch bis ${oldValidUntil.toISOString()}.` : "Der alte Schlüssel gilt nicht mehr."}`);
      } catch (e) {
        if (e instanceof NotFoundError || e instanceof InvalidOperationError) return ctx.fail(e.message);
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
      description: "Listet alle API-Schlüssel der Organisation (Name, Präfix, Scopes, Bereiche, erlaubte Adressen, zuletzt genutzt, Ablauf, Widerruf) — NIE das Klartext-Token.",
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
