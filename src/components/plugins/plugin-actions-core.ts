/** Kern der Server-Actions für Plugins: feste Texte, keine Geheimnisse, keine Texte des Anbieters. */
import { ZodError } from "zod";
import { NotFoundError } from "@/domain/errors";
import { rateLimit, RateLimitError } from "@/lib/rate-limit";
import { PluginError, type PluginTransport } from "@/lib/plugin/types";
import { disconnectPlugin, savePluginSettings, setPluginEnabled, type PluginView } from "@/domain/plugin/settings";
import { registerPlugin, startPluginConnect, testPluginConnection } from "@/domain/plugin/connect";
import { createPushKey } from "@/domain/plugin/push";
import { runPluginNow, type PluginRunDeps } from "@/domain/plugin/job";
import { requirePlugin } from "@/domain/plugin/store";
import { GENERIC_PLUGIN_ERROR, pluginErrorText, runResultText } from "./plugin-ui";

export interface PluginClientView extends Omit<PluginView, "lastRunAt"> {
  lastRunAt: string | null;
}
export function toPluginClientView(v: PluginView): PluginClientView {
  return { ...v, lastRunAt: v.lastRunAt?.toISOString() ?? null };
}

export type PluginUiResult<T> = { ok: true; data: T } | { ok: false; error: string };

async function attempt<T>(fn: () => Promise<T>): Promise<PluginUiResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof PluginError) return { ok: false, error: pluginErrorText(e.code) };
    if (e instanceof ZodError) {
      const issue = e.issues[0];
      return { ok: false, error: issue?.code === "custom" ? issue.message : "Bitte die Eingaben prüfen." };
    }
    if (e instanceof RateLimitError) return { ok: false, error: "Zu viele Versuche. Bitte in einer Minute erneut versuchen." };
    if (e instanceof NotFoundError) return { ok: false, error: "Plugin nicht gefunden." };
    console.error("Plugin-Aktion fehlgeschlagen", e instanceof Error ? e.name : "unbekannt");
    return { ok: false, error: GENERIC_PLUGIN_ERROR };
  }
}

/** Aktionen mit Verbindung zum Anbieter: begrenzt, damit Mehrfachklicks kein Kontingent verbrauchen. */
function limitProvider(orgId: string): void {
  rateLimit(`plugin-provider:${orgId}`, { limit: 10, windowMs: 60_000 });
}

export const savePluginCore = (orgId: string, actor: string, id: string, input: unknown) => attempt(async () => toPluginClientView(await savePluginSettings(orgId, id, input, actor)));
export const setPluginEnabledCore = (orgId: string, actor: string, id: string, enabled: boolean) => attempt(async () => toPluginClientView(await setPluginEnabled(orgId, id, enabled, actor)));
export const disconnectPluginCore = (orgId: string, actor: string, id: string) => attempt(async () => toPluginClientView(await disconnectPlugin(orgId, id, actor)));
export const connectPluginCore = (orgId: string, id: string) => attempt(() => startPluginConnect(orgId, id));

export const createPushKeyCore = (orgId: string, actor: string, id: string) => attempt(() => createPushKey(orgId, id, actor));

export const registerPluginCore = (orgId: string, actor: string, id: string, transport?: PluginTransport) =>
  attempt(async () => {
    limitProvider(orgId);
    await registerPlugin(orgId, id, actor, new Date(), transport);
    return null;
  });

export const testPluginCore = (orgId: string, actor: string, id: string, transport?: PluginTransport) =>
  attempt(async () => {
    limitProvider(orgId);
    await testPluginConnection(orgId, id, actor, new Date(), transport);
    return null;
  });

export const fetchPluginNowCore = (orgId: string, id: string, deps: PluginRunDeps = {}): Promise<PluginUiResult<string>> =>
  attempt(async () => {
    limitProvider(orgId);
    const r = await runPluginNow(orgId, id, new Date(), deps);
    if (r.locked) return "Ein Lauf ist bereits aktiv.";
    if (r.result.error !== null) throw new PluginError(r.result.error);
    return runResultText(requirePlugin(id).kind === "SOURCE" ? "SOURCE" : "TARGET", r.result);
  });
