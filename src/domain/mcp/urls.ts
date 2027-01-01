/**
 * Adressen des KI-Zugangs. Grundlage ist allein `APP_BASE_URL`, nie eine Kopfzeile der Anfrage: an der Adresse haengt, fuer
 * wen ein Token gilt. Ohne oeffentliche https-Adresse gibt es kein Verbinden (Ausnahme: der eigene Rechner zum Testen).
 */
import { appBaseUrlFromEnv } from "@/lib/http/base-url";

export const MCP_PATH = "/api/mcp";
export const CONNECT_PATH = "/einstellungen/api/assistent/verbinden";

export interface McpUrls {
  issuer: string;
  /** Die Adresse, die im Assistenten eingetragen wird; zugleich das Ziel (`resource`) jedes Tokens. */
  resource: string;
  resourceMetadata: string;
  authorize: string;
  token: string;
  revoke: string;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
export const isLoopbackHost = (hostname: string): boolean => LOOPBACK.has(hostname);

export function mcpUrls(): McpUrls | null {
  let base: URL;
  try {
    base = new URL(appBaseUrlFromEnv() ?? "");
  } catch {
    return null;
  }
  if (base.protocol !== "https:" && !(base.protocol === "http:" && isLoopbackHost(base.hostname))) return null;
  const o = base.origin;
  return {
    issuer: o,
    resource: `${o}${MCP_PATH}`,
    resourceMetadata: `${o}/.well-known/oauth-protected-resource${MCP_PATH}`,
    authorize: `${o}${CONNECT_PATH}`,
    token: `${o}${MCP_PATH}/token`,
    revoke: `${o}${MCP_PATH}/revoke`,
  };
}
