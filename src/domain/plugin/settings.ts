/**
 * Einstellungen der Plugins je Firma: Felder speichern, ein- und ausschalten, trennen. Geheimnisse werden nur
 * verschluesselt abgelegt und nie ausgegeben; Fehler des Anbieters stehen nur als fester Code in der Datenbank.
 */
import { ZodError } from "zod";
import { dbInternal } from "@/lib/db";
import { berlinCalendarDay } from "@/lib/berlin-time";
import { describeMailSettings } from "@/domain/email/settings";
import { logActivity } from "@/domain/activity/log";
import { PLUGINS } from "@/lib/plugin/registry";
import { PluginError, type Plugin, type PluginField } from "@/lib/plugin/types";
import { pluginSettingsInputSchema } from "@/schemas/plugin";
import { findConnection, isConnected, parseRecord, readSecrets, requireConfig, requirePlugin, writeSecrets, type ConnectionRow } from "./store";
import { MAX_FETCH_SINCE_DAYS } from "./limits";
import { recordedChange } from "@/domain/audit/record";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PluginView {
  id: string;
  kind: Plugin["kind"];
  name: string;
  summary: string;
  enabled: boolean;
  configured: boolean;
  connected: boolean;
  registered: boolean;
  registerLabel: string | null;
  /** Der Zugang ist ein API-Token statt einer Anmeldung beim Anbieter. */
  usesApiToken: boolean;
  /** Nur nicht geheime Werte. */
  values: Record<string, string>;
  /** Geheime Felder, fuer die ein Wert hinterlegt ist. */
  storedSecrets: string[];
  fetchSince: string | null;
  lastRunAt: Date | null;
  lastRunOk: boolean | null;
  lastRunError: string | null;
  lastRunFetched: number;
}

function toView(plugin: Plugin, row: ConnectionRow | null): PluginView {
  let configured = false;
  let storedSecrets: string[] = [];
  let secretError: string | null = null;
  try {
    storedSecrets = Object.keys(readSecrets(row?.secretsEnc ?? null));
    requireConfig(plugin, row);
    configured = true;
  } catch (e) {
    if (!(e instanceof PluginError)) throw e;
    if (e.code === "SECRET_UNREADABLE") secretError = e.code;
  }
  const stored = row ? parseRecord(row.configJson) : {};
  const values: Record<string, string> = {};
  for (const f of plugin.fields) if (f.type !== "secret") values[f.key] = stored[f.key] ?? f.defaultValue ?? "";
  return {
    id: plugin.id,
    kind: plugin.kind,
    name: plugin.name,
    summary: plugin.summary,
    enabled: row?.enabled ?? false,
    configured,
    // Ein Ziel braucht keine Anmeldung beim Anbieter.
    connected: plugin.kind === "TARGET" ? configured : isConnected(plugin, row),
    registered: plugin.kind !== "SOURCE" || plugin.register === undefined || row?.setupDoneAt != null,
    registerLabel: plugin.kind === "SOURCE" ? (plugin.register?.label ?? null) : null,
    usesApiToken: plugin.kind === "SOURCE" && !plugin.oauth,
    values,
    storedSecrets,
    fetchSince: row?.fetchSince?.toISOString().slice(0, 10) ?? null,
    lastRunAt: row?.lastRunAt ?? null,
    lastRunOk: row?.lastRunOk ?? null,
    lastRunError: secretError ?? row?.lastRunError ?? null,
    lastRunFetched: row?.lastRunFetched ?? 0,
  };
}

export async function listPlugins(orgId: string): Promise<PluginView[]> {
  const rows = await dbInternal.pluginConnection.findMany({ where: { orgId } });
  return PLUGINS.map((p) => toView(p, rows.find((r) => r.pluginId === p.id) ?? null));
}

export async function getPlugin(orgId: string, pluginId: string): Promise<PluginView> {
  return toView(requirePlugin(pluginId), await findConnection(orgId, pluginId));
}

function fieldError(field: PluginField, message: string): ZodError {
  return new ZodError([{ code: "custom", path: [field.key], message, input: undefined }]);
}

function checkField(field: PluginField, raw: string): string {
  const v = raw.trim();
  if (v === "") return v;
  const allowed = field.options === undefined || field.options.some((o) => o.value === v);
  const matches = field.pattern === undefined || field.pattern.test(v);
  if (v.length > field.maxLength || !allowed || !matches) throw fieldError(field, `„${field.label}“ hat kein gültiges Format.`);
  return v;
}

function parseSince(value: string | null, now: Date): Date | null {
  if (value === null) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  const today = berlinCalendarDay(now).getTime();
  if (d.getTime() > today || d.getTime() < today - MAX_FETCH_SINCE_DAYS * DAY_MS) throw new PluginError("FETCH_SINCE_INVALID");
  return d;
}

export async function savePluginSettings(orgId: string, pluginId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<PluginView> {
  const plugin = requirePlugin(pluginId);
  const input = pluginSettingsInputSchema.parse(raw);
  const row = await findConnection(orgId, pluginId);
  const fetchSince = parseSince(input.fetchSince, now);
  const oldConfig = row ? parseRecord(row.configJson) : {};
  let oldSecrets: Record<string, string> = {};
  try {
    oldSecrets = readSecrets(row?.secretsEnc ?? null);
  } catch (e) {
    // Nicht mehr lesbar (AUTH_SECRET gewechselt): Geheimnisse muessen neu eingegeben werden.
    if (!(e instanceof PluginError)) throw e;
  }
  const config: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  const changed: string[] = [];
  for (const f of plugin.fields) {
    const given = checkField(f, input.values[f.key] ?? "");
    if (f.type === "secret") {
      // Leer heisst: gespeicherten Wert behalten.
      const value = given || oldSecrets[f.key];
      if (value) secrets[f.key] = value;
      if (given && given !== oldSecrets[f.key]) changed.push(f.key);
    } else {
      const value = given || f.defaultValue || "";
      if (value) config[f.key] = value;
      if (value !== (oldConfig[f.key] ?? f.defaultValue ?? "")) changed.push(f.key);
    }
    if (f.required && !(f.type === "secret" ? secrets[f.key] : config[f.key])) throw fieldError(f, `„${f.label}“ fehlt.`);
  }
  // Ein geaenderter Zugang gehoert zu einer anderen Anwendung: Anmeldung und Registrierung gelten nicht mehr.
  const credentialsChanged = row !== null && changed.some((k) => plugin.credentialKeys.includes(k));
  const sinceChanged = (row?.fetchSince?.getTime() ?? null) !== (fetchSince?.getTime() ?? null);
  const data = {
    configJson: JSON.stringify(config),
    // Nur bei einer Änderung neu verschlüsseln: sonst stünde im Protokoll eine Änderung, die es nicht gab.
    ...(row !== null && JSON.stringify(secrets) === JSON.stringify(oldSecrets) ? {} : { secretsEnc: writeSecrets(secrets) }),
    fetchSince,
    ...(sinceChanged || changed.length > 0 ? { syncedUntil: null } : {}),
    ...(credentialsChanged ? { enabled: false, tokenEnc: null, connectedAt: null, setupDoneAt: null, oauthStateHash: null, oauthStateExpiresAt: null, lastRunError: null, lastRunOk: null } : {}),
  };
  const saved = await recordedChange({ orgId, actor, at: now }, { table: "PLUGIN", where: { orgId, pluginId } }, (tx) =>
    tx.pluginConnection.upsert({ where: { orgId_pluginId: { orgId, pluginId } }, create: { orgId, pluginId, ...data }, update: data, select: { id: true } }),
  );
  if (sinceChanged) changed.push("fetchSince");
  if (changed.length > 0) await logActivity(dbInternal, { orgId, entityType: "PLUGIN", entityId: saved.id, type: "UPDATED", actor, at: now, data: { pluginId, changed } });
  return getPlugin(orgId, pluginId);
}

export async function setPluginEnabled(orgId: string, pluginId: string, enabled: boolean, actor: string, now: Date = new Date()): Promise<PluginView> {
  const plugin = requirePlugin(pluginId);
  const row = await findConnection(orgId, pluginId);
  if (!row) {
    if (!enabled) return toView(plugin, null);
    throw new PluginError("NOT_CONFIGURED");
  }
  if (enabled) {
    requireConfig(plugin, row);
    if (plugin.kind === "SOURCE" && !isConnected(plugin, row)) throw new PluginError("NOT_CONNECTED");
    if (plugin.kind === "PUSH" && row.tokenEnc === null) throw new PluginError("KEY_MISSING");
    if (plugin.kind === "TARGET" && (await describeMailSettings(orgId)) === null) throw new PluginError("MAIL_NOT_CONFIGURED");
  }
  // Ohne Angabe beginnt der Abruf am Tag des Einschaltens: aeltere Belege koennen schon anderswo erfasst sein.
  const since = enabled && row.fetchSince === null ? { fetchSince: berlinCalendarDay(now) } : {};
  await recordedChange({ orgId, actor, at: now }, { table: "PLUGIN", where: { id: row.id } }, (tx) => tx.pluginConnection.update({ where: { id: row.id }, data: { enabled, ...since }, select: { id: true } }));
  await logActivity(dbInternal, { orgId, entityType: "PLUGIN", entityId: row.id, type: "STATUS_CHANGED", actor, at: now, data: { pluginId, enabled } });
  return getPlugin(orgId, pluginId);
}

/** Vergisst die Anmeldung beim Anbieter (bei einem API-Token das Token selbst) und schaltet den Abruf aus; angenommene Belege bleiben unveraendert. */
export async function disconnectPlugin(orgId: string, pluginId: string, actor: string, now: Date = new Date()): Promise<PluginView> {
  const plugin = requirePlugin(pluginId);
  const row = await findConnection(orgId, pluginId);
  if (row) {
    await recordedChange({ orgId, actor, at: now, action: "DISCONNECT" }, { table: "PLUGIN", where: { id: row.id } }, (tx) =>
      tx.pluginConnection.update({
        where: { id: row.id },
        data: { enabled: false, tokenEnc: null, connectedAt: null, oauthStateHash: null, oauthStateExpiresAt: null, ...(plugin.kind === "SOURCE" && !plugin.oauth ? { secretsEnc: null } : {}) },
        select: { id: true },
      }),
    );
    await logActivity(dbInternal, { orgId, entityType: "PLUGIN", entityId: row.id, type: "REVOKED", actor, at: now, data: { pluginId } });
  }
  return getPlugin(orgId, pluginId);
}

export interface PluginDocumentRow {
  id: string;
  label: string | null;
  documentDate: Date | null;
  status: string;
  reason: string | null;
  incomingInvoiceId: string | null;
  createdAt: Date;
}

export async function listPluginDocuments(orgId: string, pluginId: string, take = 50): Promise<PluginDocumentRow[]> {
  return dbInternal.pluginDocument.findMany({
    where: { orgId, pluginId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take,
    select: { id: true, label: true, documentDate: true, status: true, reason: true, incomingInvoiceId: true, createdAt: true },
  });
}

/** Kennungen der eingeschalteten Erweiterungen, ohne Zugangsdaten (Verfahrensdokumentation). */
export function enabledPlugins(orgId: string, db: Pick<typeof dbInternal, "pluginConnection"> = dbInternal): Promise<{ pluginId: string }[]> {
  return db.pluginConnection.findMany({ where: { orgId, enabled: true }, select: { pluginId: true } });
}
