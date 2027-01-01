/**
 * Verbinden eines Assistenten, erster Teil (OAuth 2.1, Autorisierungscode mit PKCE): Anfrage pruefen, Zustimmung des Inhabers
 * festhalten, Code ausstellen. Weitergeleitet wird nie von selbst, sondern erst nach einem Klick, und nur an eine Adresse aus
 * den Angaben des Programms.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { logActivity } from "@/domain/activity/log";
import { ClientError, loadClient, matchesRedirect, type ClientDeps, type McpClient } from "./client";
import { connectionScope } from "./access";
import { hashToken } from "./tokens";
import { isLoopbackHost, mcpUrls, type McpUrls } from "./urls";
import { recordCreated, recordedTx } from "@/domain/audit/record";

export const CODE_TTL_MS = 60_000;

const PARAMS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "resource", "scope"] as const;
export type AuthorizeParams = Partial<Record<(typeof PARAMS)[number], string>>;

/** `null`, wenn eine Angabe doppelt vorkommt (RFC 6749, 3.1). */
export function readAuthorizeParams(raw: Record<string, string | string[] | undefined>): AuthorizeParams | null {
  const out: AuthorizeParams = {};
  for (const key of PARAMS) {
    const v = raw[key];
    if (Array.isArray(v)) return null;
    if (v !== undefined && v !== "") out[key] = v;
  }
  return out;
}

export interface ValidRequest {
  kind: "ok";
  client: McpClient;
  redirectUri: string;
  /** Rechnername, zu dem es zurueckgeht. */
  redirectHost: string;
  /** Zurueck auf den eigenen Rechner: das kann jedes dort laufende Programm sein. */
  loopback: boolean;
  codeChallenge: string;
  state: string | undefined;
  urls: McpUrls;
}
/** Ohne sichere Adresse fuer den Rueckweg: nur eine Meldung, keine Weiterleitung. */
export interface BadRequest {
  kind: "error";
  message: string;
}
/** Programm und Rueckweg sind geprueft, die Anfrage selbst ist falsch: Meldung samt Knopf zurueck. */
export interface ReturnableError {
  kind: "return";
  message: string;
  client: McpClient;
  redirectHost: string;
  backUrl: string;
}

function backUrl(redirectUri: string, issuer: string, params: Record<string, string | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries({ ...params, iss: issuer })) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

export async function checkAuthorizeRequest(params: AuthorizeParams | null, deps: ClientDeps = {}): Promise<ValidRequest | BadRequest | ReturnableError> {
  const urls = mcpUrls();
  if (!urls) return { kind: "error", message: "Die öffentliche Adresse dieser Installation ist nicht eingestellt (APP_BASE_URL). Ohne sie lässt sich nichts verbinden." };
  if (!params) return { kind: "error", message: "Die Anfrage enthält doppelte Angaben." };
  if (!params.client_id || !params.redirect_uri) return { kind: "error", message: "Die Anfrage ist unvollständig. Starte das Verbinden noch einmal in deinem Assistenten." };

  let client: McpClient;
  try {
    client = await loadClient(params.client_id, deps);
  } catch (e) {
    if (e instanceof ClientError) return { kind: "error", message: e.message };
    throw e;
  }
  const redirectUri = params.redirect_uri;
  if (!matchesRedirect(client.redirectUris, redirectUri)) return { kind: "error", message: `Die Adresse für den Rückweg gehört nicht zu ${client.host}. Aus Sicherheitsgründen geht es hier nicht weiter.` };

  const target = new URL(redirectUri);
  const refuse = (error: string, message: string): ReturnableError => ({
    kind: "return", message, client, redirectHost: target.host, backUrl: backUrl(redirectUri, urls.issuer, { error, error_description: error, state: params.state }),
  });
  if ((params.state?.length ?? 0) > 2000) return { kind: "error", message: "Die Anfrage ist zu lang." };
  if (params.response_type !== "code") return refuse("unsupported_response_type", "Dieser Assistent fragt auf eine Art an, die hier nicht unterstützt wird.");
  if (params.code_challenge_method !== "S256" || !CHALLENGE.test(params.code_challenge ?? "")) return refuse("invalid_request", "Dieser Assistent nutzt keine ausreichend sichere Anmeldung (PKCE mit S256).");
  if (params.resource !== urls.resource) return refuse("invalid_target", `Im Assistenten steht eine andere Adresse. Trag dort genau ${urls.resource} ein.`);

  return { kind: "ok", client, redirectUri, redirectHost: target.host, loopback: target.protocol === "http:" && isLoopbackHost(target.hostname), codeChallenge: params.code_challenge!, state: params.state, urls };
}

export const connectInputSchema = z.object({
  request: z.partialRecord(z.enum(PARAMS), z.string().max(4000)),
  decision: z.discriminatedUnion("allow", [
    z.object({ allow: z.literal(false) }),
    z.object({ allow: z.literal(true), access: z.enum(["READ", "WRITE"]), irreversible: z.boolean().default(false) }),
  ]),
});

/** Prueft die Anfrage noch einmal von vorn (die Seite davor zaehlt nicht) und liefert die Adresse fuer den Rueckweg. */
export async function decideAuthorizeRequest(orgId: string, userId: string, raw: unknown, deps: ClientDeps = {}, now: Date = new Date()): Promise<{ location: string } | { error: string }> {
  const input = connectInputSchema.parse(raw);
  const req = await checkAuthorizeRequest(input.request, deps);
  if (req.kind !== "ok") return { error: req.message };
  const { decision } = input;
  if (!decision.allow) return { location: backUrl(req.redirectUri, req.urls.issuer, { error: "access_denied", state: req.state }) };

  const grant = { access: decision.access, irreversible: decision.access === "WRITE" && decision.irreversible };
  const code = randomBytes(32).toString("base64url");
  const connection = await recordedTx(orgId, async (tx) => {
    const row = await tx.mcpConnection.create({ data: { orgId, userId, clientId: req.client.clientId, clientName: req.client.name, ...grant, createdAt: now } });
    await tx.mcpAuthCode.create({
      data: {
        orgId, connectionId: row.id, codeHash: hashToken(code), clientId: req.client.clientId, redirectUri: req.redirectUri, codeChallenge: req.codeChallenge,
        resource: req.urls.resource, expiresAt: new Date(now.getTime() + CODE_TTL_MS),
      },
    });
    await recordCreated(tx, { orgId, actor: userId, at: now, extra: { host: req.client.host } }, "MCP_CONNECTION", row.id);
    return row;
  });
  await logActivity(dbInternal, { orgId, entityType: "MCP_CONNECTION", entityId: connection.id, type: "CREATED", actor: userId, data: { name: req.client.name, host: req.client.host, scope: connectionScope(grant) } });
  return { location: backUrl(req.redirectUri, req.urls.issuer, { code, state: req.state }) };
}
