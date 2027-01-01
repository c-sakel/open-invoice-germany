/** Umfang eines Zugangs: was beim Verbinden gewaehlt wurde, uebersetzt in Arten von Werkzeugen (src/mcp/http/catalog.ts). */
import type { ApiKeyScope } from "@/schemas";
import type { ToolAccess } from "@/mcp/http/tools";
import type { ToolKind } from "@/mcp/http/catalog";

/** Dieselben Namen wie bei den API-Schluesseln. `send` = festschreiben, stornieren, verschicken. */
export const MCP_SCOPES = ["read", "write", "send"] as const;

export interface ConnectionGrant {
  access: string;
  irreversible: boolean;
}

/** Unbekannte Stufe = nur lesen; Unwiderrufliches nur zusammen mit Schreiben. */
export function connectionAccess(c: ConnectionGrant): ToolAccess {
  const write = c.access === "WRITE";
  const kinds: ToolKind[] = ["read", ...(write ? (["write"] as const) : []), ...(write && c.irreversible ? (["final"] as const) : [])];
  return { kinds: new Set(kinds), rights: null };
}

export function connectionScope(c: ConnectionGrant): string {
  const { kinds } = connectionAccess(c);
  return ["read", kinds.has("write") && "write", kinds.has("final") && "send"].filter(Boolean).join(" ");
}

/** API-Schluessel: `send` allein genuegt nicht fuer Unwiderrufliches, und verwalten darf nur ein Schluessel ohne Bereichsauswahl. */
export function keyAccess(key: { scopes: readonly ApiKeyScope[]; rights: ToolAccess["rights"] }): ToolAccess {
  const has = (s: ApiKeyScope) => key.scopes.includes(s);
  const kinds: ToolKind[] = [];
  if (has("read")) kinds.push("read");
  if (has("write")) kinds.push("write");
  if (has("write") && has("send")) kinds.push("final");
  if (has("admin") && key.rights === null) kinds.push("admin");
  return { kinds: new Set(kinds), rights: key.rights };
}
