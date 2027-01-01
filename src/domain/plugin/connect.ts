/**
 * Anmeldung beim Anbieter (OAuth, Authorization Code) und einmalige Registrierung der Anwendung. Der `state` ist
 * zufaellig, zehn Minuten und einmal gueltig; gespeichert wird nur seine Pruefsumme.
 */
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { appBaseUrlFromEnv } from "@/lib/http/base-url";
import { NotFoundError } from "@/domain/errors";
import { logActivity } from "@/domain/activity/log";
import { createPluginTransport } from "@/lib/plugin/transport";
import { PluginError, type PluginTransport } from "@/lib/plugin/types";
import { openSession } from "./run";
import { findConnection, requireConfig, requireOAuthSource, requireSource, writeTokens } from "./store";
import { OAUTH_STATE_TTL_MS } from "./limits";
import { recordedChange } from "@/domain/audit/record";

export const PLUGIN_CALLBACK_PATH = "/api/plugins/oauth/callback";

/** Oeffentliche Adresse der Instanz; nur aus APP_BASE_URL, nie aus dem Host-Header. */
export function pluginOrigin(): string | null {
  const base = appBaseUrlFromEnv();
  if (base === null) return null;
  try {
    const u = new URL(base);
    return u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

function requireOrigin(): string {
  const origin = pluginOrigin();
  if (origin === null) throw new PluginError("BASE_URL_MISSING");
  return origin;
}

const hashState = (state: string) => createHash("sha256").update(state).digest("hex");

export async function startPluginConnect(orgId: string, pluginId: string, now: Date = new Date()): Promise<{ url: string }> {
  const plugin = requireOAuthSource(pluginId);
  const row = await findConnection(orgId, pluginId);
  const config = requireConfig(plugin, row);
  const redirectUri = `${requireOrigin()}${PLUGIN_CALLBACK_PATH}`;
  const state = randomBytes(32).toString("base64url");
  await dbInternal.pluginConnection.update({
    where: { orgId_pluginId: { orgId, pluginId } },
    data: { oauthStateHash: hashState(state), oauthStateExpiresAt: new Date(now.getTime() + OAUTH_STATE_TTL_MS) },
    select: { id: true },
  });
  return { url: plugin.oauth.authorizeUrl(config, redirectUri, state) };
}

/** Rueckkehr vom Anbieter. Liefert die Plugin-Kennung; der `state` ist danach in jedem Fall verbraucht. */
export async function finishPluginConnect(
  orgId: string,
  input: { state: string | null; code: string | null },
  actor: string,
  now: Date = new Date(),
  transport?: PluginTransport,
): Promise<{ pluginId: string; error: PluginError | null }> {
  if (!input.state || input.state.length > 200) throw new PluginError("STATE_INVALID");
  const oauthStateHash = hashState(input.state);
  const row = await dbInternal.pluginConnection.findFirst({ where: { orgId, oauthStateHash } });
  if (!row) throw new PluginError("STATE_INVALID");
  const used = await dbInternal.pluginConnection.updateMany({ where: { id: row.id, oauthStateHash }, data: { oauthStateHash: null, oauthStateExpiresAt: null } });
  if (used.count !== 1) throw new PluginError("STATE_INVALID");
  try {
    if (row.oauthStateExpiresAt === null || row.oauthStateExpiresAt.getTime() < now.getTime()) throw new PluginError("STATE_INVALID");
    if (!input.code || input.code.length > 4000) throw new PluginError("AUTH_REJECTED");
    const plugin = requireOAuthSource(row.pluginId);
    const config = requireConfig(plugin, row);
    const redirectUri = `${requireOrigin()}${PLUGIN_CALLBACK_PATH}`;
    const tokens = await plugin.oauth.exchangeCode({ config, now, transport: transport ?? createPluginTransport(plugin.allowedHosts) }, input.code, redirectUri);
    // Zugangsdaten waehrend der Anmeldung geaendert: das Token gehoert zu einer anderen Anwendung.
    const saved = await recordedChange({ orgId, actor, at: now }, { table: "PLUGIN", where: { id: row.id } }, (tx) => tx.pluginConnection.updateMany({
      where: { id: row.id, configJson: row.configJson, secretsEnc: row.secretsEnc },
      data: { tokenEnc: writeTokens(tokens), connectedAt: now, lastRunOk: null, lastRunError: null },
    }));
    if (saved.count !== 1) throw new PluginError("CONFLICT");
    await logActivity(dbInternal, { orgId, entityType: "PLUGIN", entityId: row.id, type: "STATUS_CHANGED", actor, at: now, data: { pluginId: row.pluginId, connected: true } });
    return { pluginId: row.pluginId, error: null };
  } catch (e) {
    if (e instanceof PluginError) return { pluginId: row.pluginId, error: e };
    throw e;
  }
}

/**
 * Registriert die Anwendung beim Anbieter. Verlangt er dafuer einen oeffentlichen Schluessel, wird ein Paar erzeugt und
 * nur der oeffentliche Teil gespeichert; der private wird verworfen, signierte Befehle sind damit unmoeglich.
 */
export async function registerPlugin(orgId: string, pluginId: string, actor: string, now: Date = new Date(), transport?: PluginTransport): Promise<void> {
  const plugin = requireSource(pluginId);
  if (!plugin.register) return;
  const row = await findConnection(orgId, pluginId);
  const config = requireConfig(plugin, row);
  if (!row) throw new PluginError("NOT_CONFIGURED");
  const domain = new URL(requireOrigin()).hostname;
  if (row.setupPublicKey === null) {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1", publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
    await dbInternal.pluginConnection.updateMany({ where: { id: row.id, setupPublicKey: null }, data: { setupPublicKey: publicKey } });
  }
  await plugin.register.run({ config, now, transport: transport ?? createPluginTransport(plugin.allowedHosts) }, domain);
  const saved = await recordedChange({ orgId, actor, at: now }, { table: "PLUGIN", where: { id: row.id } }, (tx) => tx.pluginConnection.updateMany({ where: { id: row.id, configJson: row.configJson, secretsEnc: row.secretsEnc }, data: { setupDoneAt: now } }));
  if (saved.count !== 1) throw new PluginError("CONFLICT");
  await logActivity(dbInternal, { orgId, entityType: "PLUGIN", entityId: row.id, type: "STATUS_CHANGED", actor, at: now, data: { pluginId, registered: true } });
}

/** „Verbindung testen“ bei Quellen mit API-Token: liest die erste Seite der Belegliste; gespeichert wird nur der Erfolg. */
export async function testPluginConnection(orgId: string, pluginId: string, actor: string, now: Date = new Date(), transport?: PluginTransport): Promise<void> {
  const plugin = requireSource(pluginId);
  if (plugin.oauth) throw new NotFoundError("Plugin nicht gefunden.");
  const row = await findConnection(orgId, pluginId);
  if (!row) throw new PluginError("NOT_CONFIGURED");
  await plugin.list(await openSession(plugin, row, now, transport), now, 1);
  // Zugangsdaten waehrend des Tests geaendert: das Ergebnis gilt nicht fuer den neuen Stand.
  const saved = await recordedChange({ orgId, actor, at: now }, { table: "PLUGIN", where: { id: row.id } }, (tx) => tx.pluginConnection.updateMany({ where: { id: row.id, configJson: row.configJson, secretsEnc: row.secretsEnc }, data: { connectedAt: row.connectedAt ?? now, lastRunOk: null, lastRunError: null } }));
  if (saved.count !== 1) throw new PluginError("CONFLICT");
  if (row.connectedAt === null) await logActivity(dbInternal, { orgId, entityType: "PLUGIN", entityId: row.id, type: "STATUS_CHANGED", actor, at: now, data: { pluginId, connected: true } });
}

export async function getPluginPublicKey(orgId: string, pluginId: string): Promise<string | null> {
  return (await findConnection(orgId, pluginId))?.setupPublicKey ?? null;
}
