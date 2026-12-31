/** Lesen und Entschluesseln der Verbindung einer Belegquelle; Geheimnisse verlassen `src/domain/plugin/` nie. */
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { decryptSecret, encryptSecret, PLUGIN_SECRET_PURPOSE } from "@/lib/crypto/secrets";
import { NotFoundError } from "@/domain/errors";
import { findPlugin, PLUGINS } from "@/lib/plugin/registry";
import { PluginError, type Plugin, type PluginConfig, type PluginTokens, type ReceiptOAuthSourcePlugin, type ReceiptPushPlugin, type ReceiptSourcePlugin } from "@/lib/plugin/types";

export function requirePlugin(id: string): Plugin {
  const plugin = findPlugin(id);
  if (!plugin) throw new NotFoundError("Plugin nicht gefunden.");
  return plugin;
}

/** Nur Plugins, die Belege abholen (Anmeldung, Registrierung, Abruf). */
export function requireSource(id: string): ReceiptSourcePlugin {
  const plugin = requirePlugin(id);
  if (plugin.kind !== "SOURCE") throw new NotFoundError("Plugin nicht gefunden.");
  return plugin;
}

/** Nur Quellen mit Anmeldung beim Anbieter. */
export function requireOAuthSource(id: string): ReceiptOAuthSourcePlugin {
  const plugin = requireSource(id);
  if (!plugin.oauth) throw new NotFoundError("Plugin nicht gefunden.");
  return plugin;
}

/** Nur Plugins, die Belege von einer Browser-Erweiterung annehmen. */
export function requirePush(id: string): ReceiptPushPlugin {
  const plugin = requirePlugin(id);
  if (plugin.kind !== "PUSH") throw new NotFoundError("Plugin nicht gefunden.");
  return plugin;
}

export async function findConnection(orgId: string, pluginId: string) {
  return dbInternal.pluginConnection.findUnique({ where: { orgId_pluginId: { orgId, pluginId } } });
}
export type ConnectionRow = NonNullable<Awaited<ReturnType<typeof findConnection>>>;

/** Zugang vorhanden: Anmeldung bzw. Schluessel hinterlegt, bei einem API-Token zuletzt erfolgreich getestet. */
export function isConnected(plugin: Plugin, row: Pick<ConnectionRow, "tokenEnc" | "connectedAt"> | null): boolean {
  if (row === null) return false;
  return plugin.kind === "SOURCE" && !plugin.oauth ? row.connectedAt !== null : row.tokenEnc !== null;
}

const recordSchema = z.record(z.string(), z.string());

export function parseRecord(json: string): Record<string, string> {
  try {
    const r = recordSchema.safeParse(JSON.parse(json));
    return r.success ? r.data : {};
  } catch {
    return {};
  }
}

function decrypt(enc: string): string {
  try {
    return decryptSecret(enc, PLUGIN_SECRET_PURPOSE);
  } catch {
    throw new PluginError("SECRET_UNREADABLE");
  }
}

export function readSecrets(enc: string | null): Record<string, string> {
  return enc === null ? {} : parseRecord(decrypt(enc));
}
export function writeSecrets(values: Record<string, string>): string | null {
  return Object.keys(values).length === 0 ? null : encryptSecret(JSON.stringify(values), PLUGIN_SECRET_PURPOSE);
}

/** Alle Feldwerte samt Vorgaben; wirft NOT_CONFIGURED, wenn ein Pflichtfeld fehlt. */
export function requireConfig(plugin: Plugin, row: ConnectionRow | null): PluginConfig {
  const values: Record<string, string> = row ? { ...parseRecord(row.configJson), ...readSecrets(row.secretsEnc) } : {};
  for (const f of plugin.fields) {
    if (!values[f.key] && f.defaultValue !== undefined) values[f.key] = f.defaultValue;
    if (f.required && !values[f.key]) throw new PluginError("NOT_CONFIGURED");
  }
  return values;
}

const tokenSchema = z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1), expiresAt: z.coerce.date() });

export function readTokens(enc: string): PluginTokens {
  const plain = decrypt(enc);
  try {
    return tokenSchema.parse(JSON.parse(plain));
  } catch {
    throw new PluginError("SECRET_UNREADABLE");
  }
}
export function writeTokens(t: PluginTokens): string {
  return encryptSecret(JSON.stringify(t), PLUGIN_SECRET_PURPOSE);
}

/** Beleg stammt aus einer Quelle mit Sitz im Ausland (auch wenn dieselbe Datei schon vorher hochgeladen war). */
export async function isForeignSupplierDocument(orgId: string, incomingInvoiceId: string): Promise<boolean> {
  const pluginIds = PLUGINS.flatMap((p) => (p.kind === "SOURCE" && p.foreignSupplier ? [p.id] : []));
  return (await dbInternal.pluginDocument.count({ where: { orgId, incomingInvoiceId, pluginId: { in: pluginIds } } })) > 0;
}
