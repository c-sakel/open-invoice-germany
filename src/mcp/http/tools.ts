/**
 * Die Werkzeuge des KI-Zugangs ueber HTTP: dieselben Module wie im lokalen MCP-Server, aber nur, was der Katalog fuer diesen
 * Zugang erlaubt. Ob jemand etwas darf, entscheidet sich hier, fuer die Liste wie fuer den Aufruf.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { withToolRights } from "../access";
import { registerAllTools } from "../tools";
import { createDefaultContext, fail, failUnknown, type Result } from "../tools/context";
import { hasScope, type AreaRights } from "@/lib/auth/areas";
import { getActiveOrg } from "@/lib/org";
import { FINAL_ARGS, catalogNames, isDestructive, isOpenWorld, toolEntry, type ToolKind } from "./catalog";

export interface ToolAccess {
  kinds: ReadonlySet<ToolKind>;
  /** Bereiche eines begrenzten API-Schluessels; `null` = alle. */
  rights: AreaRights | null;
}

interface Registered {
  title: string;
  description: string;
  schema: z.ZodObject | null;
  handler: (args: unknown) => Promise<Result>;
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; idempotentHint?: boolean; openWorldHint: boolean };
}

type RegisterArgs = [name: string, config: { title?: string; description?: string; inputSchema?: z.ZodRawShape | z.ZodObject }, handler: (args: unknown) => Promise<Result>];

let registry: ReadonlyMap<string, Registered> | undefined;

/** Ein einziger Aufbau je Prozess; die Module kennen nur `registerTool`. */
function tools(): ReadonlyMap<string, Registered> {
  if (registry) return registry;
  const found = new Map<string, Registered>();
  const collector = {
    registerTool(...[name, config, handler]: RegisterArgs) {
      const input = config.inputSchema;
      const schema = input === undefined ? null : input instanceof z.ZodObject ? input : z.object(input);
      found.set(name, { title: config.title ?? name, description: config.description ?? "", schema, handler });
    },
  };
  registerAllTools(collector as unknown as McpServer, createDefaultContext());
  registry = found;
  return found;
}

export const registeredToolNames = (): string[] => [...tools().keys()];

/** Lesbarer Name fuer das Protokoll; Unbekanntes bleibt, wie es geschickt wurde. */
export const toolTitle = (name: string): string => tools().get(name)?.title ?? name;

export function mayUseTool(access: ToolAccess, name: string): boolean {
  const entry = toolEntry(name);
  if (!entry || entry.kind === "local" || !access.kinds.has(entry.kind)) return false;
  return access.rights === null || hasScope(access.rights, entry.scope, entry.kind === "read" ? "READ" : "WRITE");
}

/** Angaben, mit denen ein Werkzeug festschreibt, gibt es nur mit der Erlaubnis dafuer. */
function schemaFor(name: string, tool: Registered, access: ToolAccess): z.ZodObject | null {
  const hidden = access.kinds.has("final") ? [] : (FINAL_ARGS[name] ?? []);
  if (!tool.schema || hidden.length === 0) return tool.schema;
  return z.object(Object.fromEntries(Object.entries(tool.schema.shape).filter(([k]) => !hidden.includes(k))));
}

const NO_INPUT = { type: "object", additionalProperties: false } as const;
const definitions = new Map<string, ToolDefinition>();

function define(name: string, access: ToolAccess): ToolDefinition {
  const final = access.kinds.has("final") || !FINAL_ARGS[name];
  const cacheKey = `${name}:${final}`;
  const cached = definitions.get(cacheKey);
  if (cached) return cached;
  const tool = tools().get(name)!;
  const kind = toolEntry(name)!.kind;
  const schema = schemaFor(name, tool, access);
  const definition: ToolDefinition = {
    name,
    title: tool.title,
    description: kind === "final" ? `${tool.description} Lässt sich nicht zurücknehmen oder geht nach außen: vorher beim Menschen nachfragen.` : tool.description,
    inputSchema: schema ? (z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>) : NO_INPUT,
    annotations: { title: tool.title, readOnlyHint: kind === "read", destructiveHint: isDestructive(name, kind), ...(kind === "read" ? { idempotentHint: true } : {}), openWorldHint: isOpenWorld(name) },
  };
  definitions.set(cacheKey, definition);
  return definition;
}

/** Feste Reihenfolge (Katalog), damit Programme die Liste zwischenspeichern koennen. */
export function listTools(access: ToolAccess): ToolDefinition[] {
  return catalogNames().filter((n) => tools().has(n) && mayUseTool(access, n)).map((n) => define(n, access));
}

const WHY: Record<ToolKind, string> = {
  read: "Dieser Zugang darf das nicht lesen.",
  write: "Dieser Zugang darf nur lesen. Ändern erlaubst du in OpenInvoice unter Einstellungen, API & Verbindungen, KI-Assistent.",
  final: "Festschreiben, Stornieren und Verschicken ist für diesen Zugang nicht erlaubt. Mach das in OpenInvoice selbst oder erlaube es beim Verbinden.",
  admin: "Einstellungen, Schlüssel und Webhooks lassen sich so nicht ändern. Das geht nur in OpenInvoice selbst.",
  local: "Dieses Werkzeug gibt es nur im lokalen MCP-Server.",
};

export type ToolCall = { known: false } | { known: true; allowed: boolean; result: Result };

export async function callTool(access: ToolAccess, orgId: string, name: string, args: unknown): Promise<ToolCall> {
  const tool = tools().get(name);
  const entry = toolEntry(name);
  if (!tool || !entry) return { known: false };
  const denied = (text: string): ToolCall => ({ known: true, allowed: false, result: fail(text) });
  if (!mayUseTool(access, name)) return denied(entry.kind !== "local" && access.kinds.has(entry.kind) ? "Dieser Schlüssel hat keinen Zugriff auf den Bereich." : WHY[entry.kind]);

  const given = (args ?? {}) as Record<string, unknown>;
  if (!access.kinds.has("final") && FINAL_ARGS[name]?.some((k) => given[k] !== undefined && given[k] !== false)) return denied(WHY.final);

  // Die Werkzeuge arbeiten mit dem eingerichteten Unternehmen; gehoert der Zugang zu einem anderen, geht nichts.
  if ((await getActiveOrg()).id !== orgId) return denied("Dieser Zugang gehört zu einem anderen Unternehmen.");

  let input: unknown = {};
  if (tool.schema) {
    const parsed = await tool.schema.safeParseAsync(given);
    if (!parsed.success) return { known: true, allowed: true, result: fail(`Eingabe unvollständig oder falsch: ${parsed.error.issues.slice(0, 10).map((i) => `${i.path.join(".") || "Eingabe"}: ${i.message}`).join("; ")}`) };
    input = parsed.data;
  }
  try {
    return { known: true, allowed: true, result: await withToolRights(access.rights, () => tool.handler(input)) };
  } catch (e) {
    return { known: true, allowed: true, result: failUnknown(e) };
  }
}

