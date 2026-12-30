/**
 * Abruf einer Belegquelle fuer eine Firma. Laeuft immer unter der Scheduler-Sperre `plugins` (Job oder „Jetzt abrufen“):
 * Tokens sind beim Anbieter nur einmal erneuerbar, zwei gleichzeitige Laeufe wuerden sich gegenseitig abmelden.
 * Jeder Beleg geht durch dieselbe Annahme wie ein Upload und steht danach im Status „Neu“; gebucht wird nichts.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { RateLimitError } from "@/lib/rate-limit";
import { createNotification } from "@/domain/notifications/create";
import { loadNotificationSettings } from "@/domain/notifications/settings";
import { IncomingBusyError, IncomingDuplicateError, IncomingFormatError } from "@/domain/incoming/errors";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { createPluginTransport } from "@/lib/plugin/transport";
import { PluginError, type Plugin, type PluginContext, type PluginErrorCode, type PluginSession, type PluginTransport, type ReceiptOAuthSourcePlugin, type ReceiptSourcePlugin, type SourceDocument } from "@/lib/plugin/types";
import { findConnection, readTokens, requireConfig, requireSource, writeTokens, type ConnectionRow } from "./store";
import { LOOKBACK_MS, MAX_DOCUMENT_ATTEMPTS, MAX_DOCUMENTS_PER_RUN, MAX_PAGES_PER_RUN, TOKEN_MIN_LEFT_MS } from "./limits";

export interface PluginRunResult {
  /** Uebernommene (Quelle) bzw. gesendete Belege (Ziel). */
  received: number;
  duplicates: number;
  failed: number;
  /** Es stehen noch Belege aus; der naechste Lauf macht weiter. */
  more: boolean;
  error: PluginErrorCode | null;
}

export async function notifyPlugin(orgId: string, plugin: Plugin, type: "PLUGIN_NEW" | "PLUGIN_ERROR", title: string, link: string, key: string, now: Date): Promise<void> {
  try {
    if (!(await loadNotificationSettings(orgId)).enabledTypes.includes(type)) return;
    await createNotification({ orgId, type, title, link, entityType: "PLUGIN", dedupeKey: `${type}:${plugin.id}:${key}`, at: now });
  } catch (e) {
    console.error("Belegquelle: Meldung nicht angelegt", e instanceof Error ? e.name : "unbekannt");
  }
}

/** Gueltiges Zugangstoken einer Anmeldung; ein erneuertes Paar wird gespeichert, bevor es benutzt wird (das alte ist dann verbraucht). */
async function accessToken(plugin: ReceiptOAuthSourcePlugin, row: ConnectionRow, ctx: PluginContext): Promise<string> {
  if (row.tokenEnc === null) throw new PluginError("NOT_CONNECTED");
  const tokens = readTokens(row.tokenEnc);
  if (tokens.expiresAt.getTime() - ctx.now.getTime() > TOKEN_MIN_LEFT_MS) return tokens.accessToken;
  const next = await plugin.oauth.refresh(ctx, tokens.refreshToken);
  const saved = await dbInternal.pluginConnection.updateMany({ where: { id: row.id, tokenEnc: row.tokenEnc }, data: { tokenEnc: writeTokens(next) } });
  // Inzwischen getrennt oder neu verbunden: das neue Paar gehoert nicht mehr zu dieser Verbindung.
  if (saved.count !== 1) throw new PluginError("CONFLICT");
  return next.accessToken;
}

/** Zugang fuer einen Lauf: Konfiguration, Transport und Token (aus der Anmeldung oder das hinterlegte API-Token). */
export async function openSession(plugin: ReceiptSourcePlugin, row: ConnectionRow, now: Date, transport?: PluginTransport): Promise<PluginSession> {
  const ctx: PluginContext = { config: requireConfig(plugin, row), now, transport: transport ?? createPluginTransport(plugin.allowedHosts) };
  if (plugin.oauth) return { ...ctx, accessToken: await accessToken(plugin, row, ctx) };
  return { ...ctx, config: await plugin.apiToken.prepare(ctx), accessToken: ctx.config[plugin.apiToken.field] ?? "" };
}

/** Sammelt noch nicht erledigte Belege ab `since`; `more`, wenn die Grenze je Lauf erreicht ist. */
async function pending(orgId: string, plugin: ReceiptSourcePlugin, session: PluginSession, since: Date, retryFailed: boolean): Promise<{ documents: SourceDocument[]; more: boolean }> {
  const out = new Map<string, SourceDocument>();
  for (let page = 1; page <= MAX_PAGES_PER_RUN; page += 1) {
    const r = await plugin.list(session, since, page);
    const known = await dbInternal.pluginDocument.findMany({
      where: { orgId, pluginId: plugin.id, externalId: { in: r.documents.map((d) => d.externalId) }, OR: [{ status: { not: "FAILED" } }, { reason: "NO_DOCUMENT" }, ...(retryFailed ? [] : [{ attempts: { gte: MAX_DOCUMENT_ATTEMPTS } }])] },
      select: { externalId: true },
    });
    const done = new Set(known.map((k) => k.externalId));
    for (const d of r.documents) {
      if (done.has(d.externalId) || out.has(d.externalId)) continue;
      if (out.size >= MAX_DOCUMENTS_PER_RUN) return { documents: [...out.values()], more: true };
      out.set(d.externalId, d);
    }
    if (!r.hasMore) return { documents: [...out.values()], more: false };
  }
  return { documents: [...out.values()], more: true };
}

export type Outcome = "RECEIVED" | "DUPLICATE" | "FAILED";

/** Haelt das Ergebnis je Beleg des Anbieters fest. */
async function recordDocument(orgId: string, pluginId: string, doc: SourceDocument, status: Outcome, reason: PluginErrorCode | null, incomingInvoiceId: string | null): Promise<Outcome> {
  const data = { label: doc.label, documentDate: doc.documentDate, status, reason, incomingInvoiceId };
  await dbInternal.pluginDocument.upsert({
    where: { orgId_pluginId_externalId: { orgId, pluginId, externalId: doc.externalId } },
    create: { orgId, pluginId, externalId: doc.externalId, ...data },
    update: { ...data, attempts: { increment: 1 } },
    select: { id: true },
  });
  return status;
}

/** Nimmt eine Datei wie einen Upload an und protokolliert sie; wirft BUSY, wenn die Annahme ausgelastet ist. */
export async function acceptDocument(orgId: string, pluginId: string, doc: SourceDocument, bytes: Uint8Array): Promise<Outcome> {
  try {
    await receiveIncomingInvoice(orgId, bytes, {
      channel: "PLUGIN",
      fileName: doc.fileName,
      actor: `plugin:${pluginId}`,
      docType: doc.kind,
      plugin: { pluginId, externalId: doc.externalId },
      // In derselben Transaktion wie der Beleg: kein Beleg ohne Protokollzeile und umgekehrt.
      withinTx: async (tx, incomingInvoiceId) => {
        const data = { label: doc.label, documentDate: doc.documentDate, status: "RECEIVED", reason: null, incomingInvoiceId };
        await tx.pluginDocument.upsert({
          where: { orgId_pluginId_externalId: { orgId, pluginId, externalId: doc.externalId } },
          create: { orgId, pluginId, externalId: doc.externalId, ...data },
          update: { ...data, attempts: { increment: 1 } },
          select: { id: true },
        });
      },
    });
    return "RECEIVED";
  } catch (e) {
    if (e instanceof IncomingDuplicateError) return recordDocument(orgId, pluginId, doc, "DUPLICATE", null, e.existingId);
    if (e instanceof IncomingFormatError) return recordDocument(orgId, pluginId, doc, "FAILED", "FILE_REJECTED", null);
    if (e instanceof IncomingBusyError || e instanceof RateLimitError) throw new PluginError("BUSY");
    throw e;
  }
}

const DOCUMENT_ERRORS: ReadonlySet<PluginErrorCode> = new Set(["NOT_A_PDF", "TOO_LARGE", "PROVIDER_ERROR", "NO_DOCUMENT", "DOCUMENT_UNAVAILABLE"]);

async function takeDocument(orgId: string, plugin: ReceiptSourcePlugin, session: PluginSession, doc: SourceDocument): Promise<Outcome> {
  let bytes: Uint8Array;
  try {
    bytes = await plugin.download(session, doc);
  } catch (e) {
    // Nur Fehler dieses einen Belegs; Anmelde-, Netz- und Limitfehler beenden den Lauf und zaehlen nicht als Versuch.
    if (e instanceof PluginError && DOCUMENT_ERRORS.has(e.code)) return recordDocument(orgId, plugin.id, doc, "FAILED", e.code, null);
    throw e;
  }
  return acceptDocument(orgId, plugin.id, doc, bytes);
}

const ERROR_TITLES: Partial<Record<PluginErrorCode, string>> = {
  AUTH_EXPIRED: "Die Anmeldung ist abgelaufen. Bitte neu verbinden.",
  SCOPE_MISSING: "Dem Konto fehlt die Berechtigung. Bitte neu verbinden.",
  TOKEN_REJECTED: "Das API-Token wurde abgelehnt. Bitte Token und Berechtigung prüfen.",
  ACCOUNT_UNCLEAR: "Das Konto ist nicht eindeutig. Bitte die Konto-ID eintragen.",
  NOT_REGISTERED: "Die Anwendung ist beim Anbieter noch nicht registriert.",
  SECRET_UNREADABLE: "Die gespeicherten Zugangsdaten sind nicht lesbar. Bitte neu eingeben.",
};

/** `retryFailed`: von Hand ausgeloest, versucht auch Belege, die der Job nach mehreren Fehlern aufgegeben hat. */
export async function fetchPluginForOrg(orgId: string, pluginId: string, now: Date, transport?: PluginTransport, retryFailed = false): Promise<PluginRunResult> {
  const plugin = requireSource(pluginId);
  const result: PluginRunResult = { received: 0, duplicates: 0, failed: 0, more: false, error: null };
  const row = await findConnection(orgId, pluginId);
  if (!row || !row.enabled) return { ...result, error: "DISABLED" };
  try {
    const session = await openSession(plugin, row, now, transport);
    const begin = row.fetchSince ?? row.connectedAt ?? now;
    const since = row.syncedUntil ? new Date(Math.max(begin.getTime(), row.syncedUntil.getTime() - LOOKBACK_MS)) : begin;
    const todo = await pending(orgId, plugin, session, since, retryFailed);
    result.more = todo.more;
    for (const doc of todo.documents) {
      const outcome = await takeDocument(orgId, plugin, session, doc);
      if (outcome === "RECEIVED") result.received += 1;
      else if (outcome === "DUPLICATE") result.duplicates += 1;
      else result.failed += 1;
    }
  } catch (e) {
    if (!(e instanceof PluginError)) throw e;
    // Ausgelastete Annahme oder Limit des Anbieters: kein Fehler, der naechste Lauf macht weiter.
    if (e.code === "BUSY") result.more = true;
    else result.error = e.code;
  }
  const complete = result.error === null && !result.more;
  await dbInternal.pluginConnection.updateMany({
    // Waehrend des Laufs geaenderte Einstellungen behalten ihren zurueckgesetzten Stand.
    where: { id: row.id, configJson: row.configJson, fetchSince: row.fetchSince },
    data: { lastRunAt: now, lastRunOk: result.error === null, lastRunError: result.error, lastRunFetched: result.received, ...(complete ? { syncedUntil: now } : {}) },
  });
  const day = berlinDateKey(now);
  const settings = `/einstellungen/plugins/${plugin.id}`;
  if (result.error !== null) await notifyPlugin(orgId, plugin, "PLUGIN_ERROR", `${plugin.name}: ${ERROR_TITLES[result.error] ?? "Der Abruf ist fehlgeschlagen."}`, settings, `${result.error}:${day}`, now);
  if (result.failed > 0) await notifyPlugin(orgId, plugin, "PLUGIN_ERROR", `${plugin.name}: Nicht alle Belege konnten geladen werden.`, settings, `DOCUMENTS:${day}`, now);
  if (result.received > 0) await notifyPlugin(orgId, plugin, "PLUGIN_NEW", `${plugin.name}: Neue Belege warten auf Prüfung.`, "/eingang", day, now);
  return result;
}
