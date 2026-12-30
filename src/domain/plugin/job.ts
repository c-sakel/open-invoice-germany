/** Scheduler-Job `plugins`: ruft faellige Belegquellen aller Firmen ab und gibt danach Belege an Ziele weiter. Summary nur mit Zahlen. */
import { dbInternal } from "@/lib/db";
import type { MailProvider } from "@/lib/mail/provider";
import { PLUGINS } from "@/lib/plugin/registry";
import { PluginError, type PluginTransport } from "@/lib/plugin/types";
import { withJobLock } from "@/domain/scheduler/lock";
import { forwardForOrg } from "./forward";
import { fetchPluginForOrg, type PluginRunResult } from "./run";
import { requirePlugin } from "./store";
import { RETRY_AFTER_ERROR_MS } from "./limits";

const HOUR_MS = 60 * 60 * 1000;

/** Offener Rest sofort weiter, nach einem Fehler nach einer Stunde, sonst im Takt des Plugins. */
export function isPluginDue(c: { lastRunAt: Date | null; lastRunOk: boolean | null; syncedUntil: Date | null }, pollHours: number, now: Date): boolean {
  if (c.lastRunAt === null || c.lastRunOk === null) return true;
  const age = now.getTime() - c.lastRunAt.getTime();
  if (!c.lastRunOk) return age >= RETRY_AFTER_ERROR_MS;
  if (c.syncedUntil === null || c.syncedUntil.getTime() < c.lastRunAt.getTime()) return true;
  return age >= pollHours * HOUR_MS;
}

/** Nur fuer Tests: Attrappen statt Netz. */
export interface PluginRunDeps {
  transport?: PluginTransport;
  mail?: MailProvider;
}

function runOne(orgId: string, pluginId: string, now: Date, deps: PluginRunDeps, manual: boolean): Promise<PluginRunResult> {
  const plugin = requirePlugin(pluginId);
  if (plugin.kind === "PUSH") throw new PluginError("DISABLED");
  return plugin.kind === "SOURCE" ? fetchPluginForOrg(orgId, pluginId, now, deps.transport, manual) : forwardForOrg(orgId, plugin, now, deps.mail, manual);
}

export async function runPluginsJob(now: Date, deps: PluginRunDeps = {}): Promise<{ plugins: number; received: number; forwarded: number; failed: number; errors: number }> {
  const summary = { plugins: 0, received: 0, forwarded: 0, failed: 0, errors: 0 };
  // Reihenfolge der Registrierung: Quellen vor Zielen.
  for (const plugin of PLUGINS) {
    // Belege der Browser-Erweiterung kommen auf Klick herein, hier gibt es nichts abzurufen.
    if (plugin.kind === "PUSH") continue;
    const rows = await dbInternal.pluginConnection.findMany({
      // Ohne Anmeldung hat eine Quelle nichts abzurufen; die abgelaufene Anmeldung hat der letzte Lauf gemeldet.
      where: { pluginId: plugin.id, enabled: true, ...(plugin.kind !== "SOURCE" ? {} : plugin.oauth ? { tokenEnc: { not: null } } : { connectedAt: { not: null } }) },
      select: { orgId: true, lastRunAt: true, lastRunOk: true, syncedUntil: true },
      orderBy: { orgId: "asc" },
    });
    for (const row of rows) {
      // Ziele pruefen bei jedem Lauf des Schedulers auf neue Belege (nur Datenbank).
      if (!isPluginDue(row, plugin.kind === "SOURCE" ? plugin.pollHours : 0, now)) continue;
      summary.plugins += 1;
      try {
        const r = await runOne(row.orgId, plugin.id, now, deps, false);
        summary[plugin.kind === "SOURCE" ? "received" : "forwarded"] += r.received;
        summary.failed += r.failed;
        if (r.error !== null) summary.errors += 1;
      } catch (e) {
        summary.errors += 1;
        console.error("Plugin: Lauf fehlgeschlagen", plugin.id, e instanceof Error ? e.name : "unbekannt");
      }
    }
  }
  return summary;
}

/** „Jetzt abrufen“ bzw. „Jetzt weiterleiten“ fuer die eigene Firma, unter derselben Sperre wie der Job. */
export async function runPluginNow(orgId: string, pluginId: string, now: Date = new Date(), deps: PluginRunDeps = {}): Promise<{ locked: true } | { locked: false; result: PluginRunResult }> {
  const r = await withJobLock("plugins", "MANUAL", now, async () => ({ ...(await runOne(orgId, pluginId, now, deps, true)) }));
  return r.locked ? { locked: true } : { locked: false, result: r.value };
}
