/**
 * `/api/mcp`: KI-Assistenten greifen hier auf die Werkzeuge zu. Reihenfolge je Anfrage: Hauptschalter, Herkunft, Bremse,
 * Anmeldung (Token einer Verbindung oder API-Schluessel), Nachricht. Nie ueber das Sitzungs-Cookie. Jeder Aufruf eines
 * Werkzeugs steht im Anfrageprotokoll, auch wenn das Protokoll der REST-API aus ist.
 */
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { REQUEST_ID_HEADER, bearerToken, readBodyTextLimited } from "@/api/auth";
import { PayloadTooLargeError } from "@/api/errors";
import { RateLimitError, checkApiRateLimit, checkPreAuthRateLimit } from "@/api/rate-limit";
import { ApiAuthError, ApiIpError, verifyApiToken } from "@/domain/api-key/verify";
import { loadApiSettings } from "@/domain/api-log/settings";
import { logApiRequest } from "@/domain/api-log/write";
import { connectionAccess, keyAccess } from "@/domain/mcp/access";
import { isMcpEnabled } from "@/domain/mcp/settings";
import { ACCESS_PREFIX, verifyAccessToken } from "@/domain/mcp/tokens";
import { MCP_PATH, mcpUrls } from "@/domain/mcp/urls";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import { getActiveOrg } from "@/lib/org";
import { rateLimit } from "@/lib/rate-limit";
import { describeError } from "@/lib/safe-error";
import { handleRpc, rpcError, type RpcReply } from "./rpc";
import type { ToolAccess } from "./tools";

/** Belege kommen als Base64 (bis 10 MB Datei). */
const MAX_BODY_BYTES = 14 * 1024 * 1024;
const CONNECTION_LIMIT = { limit: 300, windowMs: 60_000 };

interface Caller {
  orgId: string;
  access: ToolAccess;
  apiKeyId: string | null;
  connectionId: string | null;
}

function reply({ status, body }: Pick<RpcReply, "status" | "body">, headers: Record<string, string> = {}): NextResponse {
  const h = { "cache-control": "private, no-store", ...headers };
  return body === null ? new NextResponse(null, { status, headers: h }) : NextResponse.json(body, { status, headers: h });
}

/** Sagt dem Assistenten, wo er sich anmelden kann (RFC 9728). Ohne oeffentliche Adresse bleibt nur der API-Schluessel. */
function unauthorized(hadToken: boolean): NextResponse {
  const urls = mcpUrls();
  const parts = [...(hadToken ? ['error="invalid_token"'] : []), ...(urls ? [`resource_metadata="${urls.resourceMetadata}"`] : []), 'scope="read"'];
  return reply(rpcError(401, null, -32001, "Nicht angemeldet."), { "www-authenticate": `Bearer ${parts.join(", ")}` });
}

/** Browser nennen ihre Herkunft; eine fremde Seite hat hier nichts verloren. Assistenten rufen von Server zu Server auf. */
export function foreignOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (origin === null) return false;
  return origin !== mcpUrls()?.issuer && !isSameOriginHeaders(req.headers, new URL(req.url).host);
}

async function authenticate(token: string, ip: string | null): Promise<Caller | null> {
  if (token.startsWith(ACCESS_PREFIX)) {
    const c = await verifyAccessToken(token);
    if (!c) return null;
    rateLimit(`mcp:${c.id}`, CONNECTION_LIMIT);
    return { orgId: c.orgId, access: connectionAccess(c), apiKeyId: null, connectionId: c.id };
  }
  const key = await verifyApiToken(token, { ip });
  checkApiRateLimit(key.id);
  return { orgId: key.orgId, access: keyAccess(key), apiKeyId: key.id, connectionId: null };
}

const LOG_STATUS = { ok: 200, denied: 403, failed: 422, unknown: 404 } as const;
const LOG_CODE = { ok: null, denied: "FORBIDDEN", failed: "TOOL_ERROR", unknown: "NOT_FOUND" } as const;

async function log(req: Request, requestId: string, startedAt: number, who: Pick<Caller, "orgId" | "apiKeyId" | "connectionId">, call: { tool: string | null; status: number; errorCode: string | null; args?: unknown; text?: string | null }): Promise<void> {
  try {
    await logApiRequest(
      {
        ...who, requestId, method: "POST", path: MCP_PATH, query: null, status: call.status, durationMs: Date.now() - startedAt, errorCode: call.errorCode,
        ip: clientIpFromHeaders(req.headers), userAgent: req.headers.get("user-agent"), source: "MCP", tool: call.tool,
        requestBody: call.args === undefined ? null : JSON.stringify(call.args), responseBody: call.text ? JSON.stringify({ error: call.text }) : null,
      },
      await loadApiSettings(who.orgId),
    );
  } catch (e) {
    console.error("MCP-Protokoll:", describeError(e));
  }
}

export async function handleMcpPost(req: Request): Promise<NextResponse> {
  const startedAt = Date.now();
  const requestId = randomUUID();
  const ip = clientIpFromHeaders(req.headers);
  let res: NextResponse;
  try {
    res = await run();
  } catch (e) {
    if (e instanceof RateLimitError) res = reply(rpcError(429, null, -32002, "Zu viele Anfragen, bitte kurz warten."), { "retry-after": String(Math.ceil(e.retryAfterMs / 1000)) });
    else if (e instanceof ApiIpError) {
      void log(req, requestId, startedAt, { orgId: e.key.orgId, apiKeyId: e.key.id, connectionId: null }, { tool: null, status: 403, errorCode: "FORBIDDEN" });
      res = reply(rpcError(403, null, -32003, e.message));
    } else if (e instanceof ApiAuthError) res = unauthorized(true);
    else if (e instanceof PayloadTooLargeError) res = reply(rpcError(413, null, -32600, "Die Anfrage ist zu groß."));
    else {
      console.error("POST /api/mcp:", describeError(e));
      res = reply(rpcError(500, null, -32603, "Interner Fehler"));
    }
  }
  res.headers.set(REQUEST_ID_HEADER, requestId);
  return res;

  async function run(): Promise<NextResponse> {
    checkPreAuthRateLimit(ip);
    const org = await getActiveOrg().catch(() => null);
    if (!org || !(await isMcpEnabled(org.id))) return reply(rpcError(404, null, -32004, "Der Zugang für KI-Assistenten ist ausgeschaltet."));
    if (foreignOrigin(req)) return reply(rpcError(403, null, -32003, "Herkunft nicht erlaubt."));
    const token = bearerToken(req);
    if (!token) return unauthorized(false);
    const caller = await authenticate(token, ip);
    if (!caller || caller.orgId !== org.id) return unauthorized(true);

    let message: unknown;
    try {
      message = JSON.parse(await readBodyTextLimited(req, MAX_BODY_BYTES));
    } catch (e) {
      if (e instanceof PayloadTooLargeError) throw e;
      return reply(rpcError(400, null, -32700, "Parse error"));
    }
    const answer = await handleRpc(message, req.headers, caller.access, caller.orgId);
    if (answer.call) await log(req, requestId, startedAt, caller, { tool: answer.call.tool, status: LOG_STATUS[answer.call.outcome], errorCode: LOG_CODE[answer.call.outcome], args: answer.call.args, text: answer.call.text });
    return reply(answer);
  }
}
