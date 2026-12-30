/** Scheduler-Job `plugins`: ruft faellige Belegquellen aller Firmen nacheinander ab. Summary nur mit Zahlen. */
import { dbInternal } from "@/lib/db";
import { findReceiptSource } from "@/lib/plugin/registry";
import type { PluginTransport } from "@/lib/plugin/types";
import { withJobLock } from "@/domain/scheduler/lock";
import { fetchPluginForOrg, type PluginRunResult } from "./run";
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

export async function runPluginsJob(now: Date, transport?: PluginTransport): Promise<{ sources: number; received: number; failed: number; errors: number }> {
  const summary = { sources: 0, received: 0, failed: 0, errors: 0 };
  // Ohne Anmeldung gibt es nichts abzurufen; die abgelaufene Anmeldung hat der letzte Lauf gemeldet.
  const rows = await dbInternal.pluginConnection.findMany({
    where: { enabled: true, tokenEnc: { not: null } },
    select: { orgId: true, pluginId: true, lastRunAt: true, lastRunOk: true, syncedUntil: true },
    orderBy: [{ orgId: "asc" }, { pluginId: "asc" }],
  });
  for (const row of rows) {
    const plugin = findReceiptSource(row.pluginId);
    if (!plugin || !isPluginDue(row, plugin.pollHours, now)) continue;
    summary.sources += 1;
    try {
      const r = await fetchPluginForOrg(row.orgId, row.pluginId, now, transport);
      summary.received += r.received;
      summary.failed += r.failed;
      if (r.error !== null) summary.errors += 1;
    } catch (e) {
      summary.errors += 1;
      console.error("Belegquelle: Abruf fehlgeschlagen", row.pluginId, e instanceof Error ? e.name : "unbekannt");
    }
  }
  return summary;
}

/** „Jetzt abrufen“ fuer eine Quelle der eigenen Firma, unter derselben Sperre wie der Job. */
export async function runPluginNow(orgId: string, pluginId: string, now: Date = new Date(), transport?: PluginTransport): Promise<{ locked: true } | { locked: false; result: PluginRunResult }> {
  const r = await withJobLock("plugins", "MANUAL", now, async () => ({ ...(await fetchPluginForOrg(orgId, pluginId, now, transport, true)) }));
  return r.locked ? { locked: true } : { locked: false, result: r.value };
}
