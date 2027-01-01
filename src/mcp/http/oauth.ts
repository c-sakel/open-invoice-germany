/** Die offenen Adressen rund um das Verbinden eines Assistenten: Angaben zum Nachlesen (RFC 9728, RFC 8414), Token holen, abmelden. */
import { NextResponse } from "next/server";
import { readBodyTextLimited } from "@/api/auth";
import { PayloadTooLargeError } from "@/api/errors";
import { MCP_SCOPES } from "@/domain/mcp/access";
import { isMcpEnabled } from "@/domain/mcp/settings";
import { OAuthError, revokeRequest, tokenRequest } from "@/domain/mcp/tokens";
import { mcpUrls, type McpUrls } from "@/domain/mcp/urls";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { getActiveOrg } from "@/lib/org";
import { RateLimitError, rateLimit } from "@/lib/rate-limit";
import { describeError } from "@/lib/safe-error";
import { foreignOrigin } from "./endpoint";

const NO_STORE = { "cache-control": "no-store", pragma: "no-cache" };
const MAX_FORM_BYTES = 16 * 1024;
const LIMIT = { limit: 30, windowMs: 60_000 };

async function activeUrls(): Promise<McpUrls | null> {
  const org = await getActiveOrg().catch(() => null);
  return org && (await isMcpEnabled(org.id)) ? mcpUrls() : null;
}

const notFound = (): NextResponse => NextResponse.json({ error: "Nicht gefunden" }, { status: 404, headers: NO_STORE });

export async function resourceMetadata(): Promise<NextResponse> {
  const urls = await activeUrls();
  if (!urls) return notFound();
  return NextResponse.json(
    { resource: urls.resource, authorization_servers: [urls.issuer], scopes_supported: MCP_SCOPES, bearer_methods_supported: ["header"], resource_name: "OpenInvoice Germany" },
    { headers: NO_STORE },
  );
}

export async function serverMetadata(): Promise<NextResponse> {
  const urls = await activeUrls();
  if (!urls) return notFound();
  return NextResponse.json(
    {
      issuer: urls.issuer,
      authorization_endpoint: urls.authorize,
      token_endpoint: urls.token,
      revocation_endpoint: urls.revoke,
      scopes_supported: MCP_SCOPES,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    },
    { headers: NO_STORE },
  );
}

async function form(req: Request, name: string, run: (f: URLSearchParams) => Promise<unknown>): Promise<NextResponse> {
  const fail = (status: number, error: string, description: string, headers = {}): NextResponse => NextResponse.json({ error, error_description: description }, { status, headers: { ...NO_STORE, ...headers } });
  try {
    rateLimit(`mcp-${name}:${clientIpFromHeaders(req.headers) ?? "unknown"}`, LIMIT);
    if (!(await activeUrls())) return notFound();
    if (foreignOrigin(req)) return fail(403, "invalid_request", "Origin not allowed.");
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) return fail(400, "invalid_request", "Use application/x-www-form-urlencoded.");
    const result = await run(new URLSearchParams(await readBodyTextLimited(req, MAX_FORM_BYTES)));
    return NextResponse.json(result ?? {}, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof OAuthError) return fail(400, e.code, e.message);
    if (e instanceof RateLimitError) return fail(429, "temporarily_unavailable", "Too many requests.", { "retry-after": String(Math.ceil(e.retryAfterMs / 1000)) });
    if (e instanceof PayloadTooLargeError) return fail(413, "invalid_request", "Request too large.");
    console.error(`POST /api/mcp/${name}:`, describeError(e));
    return fail(500, "server_error", "Internal error.");
  }
}

export const handleToken = (req: Request): Promise<NextResponse> => form(req, "token", (f) => tokenRequest(f));
export const handleRevoke = (req: Request): Promise<NextResponse> => form(req, "revoke", (f) => revokeRequest(f));
