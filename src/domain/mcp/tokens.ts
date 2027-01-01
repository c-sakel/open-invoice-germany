/**
 * Verbinden eines Assistenten, zweiter Teil: Code gegen Token tauschen, Token erneuern, Token pruefen. In der Datenbank stehen
 * nur Pruefsummen. Ein Code und ein Erneuerungstoken gelten genau einmal; taucht eins davon ein zweites Mal auf, hat es
 * vermutlich jemand mitgelesen, und die ganze Verbindung endet.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { dbInternal } from "@/lib/db";
import type { McpConnection } from "@/generated/prisma/client";
import { accessEnded } from "@/lib/auth/access-ended";
import { connectionScope } from "./access";
import { endConnection } from "./connections";
import { isMcpEnabled } from "./settings";
import { mcpUrls } from "./urls";

export const ACCESS_TTL_MS = 30 * 60_000;
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
export const ACCESS_PREFIX = "oigm_";
const REFRESH_PREFIX = "oigr_";
const LAST_USED_THROTTLE_MS = 60_000;

export const hashToken = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");

/** Fehler in der Sprache von OAuth (RFC 6749, 5.2). Die Beschreibung verraet nicht, woran genau es lag. */
export class OAuthError extends Error {
  constructor(
    readonly code: "invalid_request" | "invalid_grant" | "invalid_target" | "unsupported_grant_type" | "invalid_client",
    message: string,
  ) {
    super(message);
  }
}
const deadGrant = (): OAuthError => new OAuthError("invalid_grant", "The grant is invalid, expired or already used.");

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

type Live = Pick<McpConnection, "id" | "orgId" | "userId" | "clientId" | "clientName" | "access" | "irreversible" | "revokedAt" | "lastUsedAt">;

/** Gilt nur, solange die Person, die zugestimmt hat, Inhaber ist und sich anmelden darf. */
async function ownerActive(c: Live, now: Date): Promise<boolean> {
  const user = await dbInternal.user.findUnique({ where: { id: c.userId }, select: { role: true, orgId: true, blockedAt: true, accessExpiresAt: true } });
  return user !== null && user.role === "INHABER" && (user.orgId === null || user.orgId === c.orgId) && !accessEnded(user, now);
}

async function assertUsable(c: Live | null, now: Date): Promise<Live> {
  if (!c || c.revokedAt !== null || !(await ownerActive(c, now)) || !(await isMcpEnabled(c.orgId))) throw deadGrant();
  return c;
}

async function issue(c: Live, resource: string, now: Date): Promise<TokenResponse> {
  const access = ACCESS_PREFIX + randomBytes(32).toString("base64url");
  const refresh = REFRESH_PREFIX + randomBytes(32).toString("base64url");
  const row = (kind: "ACCESS" | "REFRESH", token: string, ttl: number) => ({ orgId: c.orgId, connectionId: c.id, kind, tokenHash: hashToken(token), resource, createdAt: now, expiresAt: new Date(now.getTime() + ttl) });
  await dbInternal.mcpToken.createMany({ data: [row("ACCESS", access, ACCESS_TTL_MS), row("REFRESH", refresh, REFRESH_TTL_MS)] });
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: connectionScope(c) };
}

function verifierMatches(verifier: string, challenge: string): boolean {
  const actual = Buffer.from(createHash("sha256").update(verifier, "ascii").digest("base64url"));
  const expected = Buffer.from(challenge);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function redeemCode(form: URLSearchParams, now: Date): Promise<TokenResponse> {
  const code = form.get("code");
  const verifier = form.get("code_verifier");
  const clientId = form.get("client_id");
  const redirectUri = form.get("redirect_uri");
  if (!code || !verifier || !clientId || !redirectUri) throw new OAuthError("invalid_request", "code, code_verifier, client_id and redirect_uri are required.");
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) throw new OAuthError("invalid_request", "code_verifier is malformed.");

  const row = await dbInternal.mcpAuthCode.findUnique({ where: { codeHash: hashToken(code) } });
  if (!row) throw deadGrant();
  if (row.usedAt !== null) {
    await endConnection(row.connectionId, now, "code-reuse");
    throw deadGrant();
  }
  if (row.expiresAt <= now || row.clientId !== clientId || row.redirectUri !== redirectUri || !verifierMatches(verifier, row.codeChallenge)) throw deadGrant();
  checkResource(form, row.resource);
  // Von zwei gleichzeitigen Versuchen gewinnt genau einer; der zweite gilt als Wiederholung.
  const claimed = await dbInternal.mcpAuthCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
  if (claimed.count !== 1) {
    await endConnection(row.connectionId, now, "code-reuse");
    throw deadGrant();
  }
  const connection = await assertUsable(await dbInternal.mcpConnection.findUnique({ where: { id: row.connectionId } }), now);
  return issue(connection, row.resource, now);
}

async function refresh(form: URLSearchParams, now: Date): Promise<TokenResponse> {
  const token = form.get("refresh_token");
  const clientId = form.get("client_id");
  if (!token || !clientId) throw new OAuthError("invalid_request", "refresh_token and client_id are required.");
  const row = await dbInternal.mcpToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { connection: true } });
  if (!row || row.kind !== "REFRESH") throw deadGrant();
  if (row.usedAt !== null) {
    await endConnection(row.connectionId, now, "refresh-reuse");
    throw deadGrant();
  }
  if (row.expiresAt <= now || row.connection.clientId !== clientId) throw deadGrant();
  checkResource(form, row.resource);
  const connection = await assertUsable(row.connection, now);
  const claimed = await dbInternal.mcpToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
  if (claimed.count !== 1) {
    await endConnection(row.connectionId, now, "refresh-reuse");
    throw deadGrant();
  }
  return issue(connection, row.resource, now);
}

function checkResource(form: URLSearchParams, expected: string): void {
  const resource = form.get("resource");
  if (resource !== null && resource !== expected) throw new OAuthError("invalid_target", "The token is not available for this resource.");
}

export async function tokenRequest(form: URLSearchParams, now: Date = new Date()): Promise<TokenResponse> {
  for (const key of new Set(form.keys())) if (form.getAll(key).length > 1) throw new OAuthError("invalid_request", `Parameter ${key.slice(0, 40)} is repeated.`);
  switch (form.get("grant_type")) {
    case "authorization_code":
      return redeemCode(form, now);
    case "refresh_token":
      return refresh(form, now);
    default:
      throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
  }
}

/** Abmelden durch das Programm selbst (RFC 7009): beendet die ganze Verbindung. Unbekannte Token sind kein Fehler. */
export async function revokeRequest(form: URLSearchParams, now: Date = new Date()): Promise<void> {
  const token = form.get("token");
  if (!token) throw new OAuthError("invalid_request", "token is required.");
  const row = await dbInternal.mcpToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { connection: { select: { clientId: true } } } });
  const clientId = form.get("client_id");
  if (!row || (clientId !== null && clientId !== row.connection.clientId)) return;
  await endConnection(row.connectionId, now, "client");
}

/** Verbindung zu einem Zugriffstoken, oder `null`. Wird bei jeder Anfrage neu geprueft: Trennen und Sperren wirken sofort. */
export async function verifyAccessToken(token: string, now: Date = new Date()): Promise<Live | null> {
  if (!token.startsWith(ACCESS_PREFIX)) return null;
  const row = await dbInternal.mcpToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { connection: true } });
  if (!row || row.kind !== "ACCESS" || row.expiresAt <= now || row.resource !== mcpUrls()?.resource) return null;
  const c = row.connection;
  if (c.revokedAt !== null || !(await ownerActive(c, now))) return null;
  if (!c.lastUsedAt || now.getTime() - c.lastUsedAt.getTime() > LAST_USED_THROTTLE_MS) await dbInternal.mcpConnection.update({ where: { id: c.id }, data: { lastUsedAt: now } });
  return c;
}
