/**
 * Kontrollen im Hintergrund: haelt den letzten Stand fest (Startseite), schreibt zum Monatswechsel den Kontrollbericht und meldet
 * neue rote Punkte. Gemeldet wird gesammelt und hoechstens einmal: liegt noch eine ungelesene Meldung da, wird ihr Text
 * aktualisiert, statt eine zweite anzulegen. Kontrollen mit eigener Meldung (Sicherung, Kette, Speicherplatz) bleiben aussen vor.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { createNotification } from "@/domain/notifications/create";
import { loadNotificationSettings } from "@/domain/notifications/settings";
import { CONTROLS } from "./registry";
import { createControlReport } from "./report";
import { runControls, type RunControlsOptions } from "./run";
import { headline } from "./state-text";
import type { ControlOverview } from "./types";

/** So oft rechnet der Hintergrundlauf den Stand neu. */
export const CONTROL_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const AUDIT_OVERVIEW_PATH = "/einstellungen/pruefung";

// Erst beim Aufruf gelesen: die Kontrollen haengen ueber Umwege selbst am Hintergrundlauf (Ringbezug beim Laden).
const keysWith = (flag: "ownAlarm" | "onStartPage"): Set<string> => new Set(CONTROLS.filter((c) => c[flag]).map((c) => c.key));

function keysOf(json: string | undefined): string[] {
  try {
    const v: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Meldet neue rote Punkte; liefert die Liste, die damit als gemeldet gilt. */
async function notifyNewActions(orgId: string, overview: ControlOverview, notified: readonly string[], now: Date): Promise<string[]> {
  const ownAlarm = keysWith("ownAlarm");
  const red = overview.rows.filter((r) => r.state === "ACTION" && !ownAlarm.has(r.key));
  const keys = red.map((r) => r.key);
  const unread = await dbInternal.notification.findFirst({ where: { orgId, type: "AUDIT_CONTROL", readAt: null }, orderBy: { createdAt: "desc" }, select: { id: true } });
  if (red.length === 0) {
    // Alles behoben: die alte Meldung ist ueberholt.
    if (unread) await dbInternal.notification.update({ where: { id: unread.id }, data: { readAt: now } });
    return [];
  }
  if (keys.every((k) => notified.includes(k))) return keys;
  if (!(await loadNotificationSettings(orgId)).enabledTypes.includes("AUDIT_CONTROL")) return keys;
  const title = `Prüfung: ${headline({ action: red.length, hint: 0 })}`;
  const body = red.map((r) => r.text).join(" ").slice(0, 500);
  if (unread) await dbInternal.notification.update({ where: { id: unread.id }, data: { title, body } });
  else await createNotification({ orgId, type: "AUDIT_CONTROL", title, body, link: AUDIT_OVERVIEW_PATH, entityType: "AUDIT_CONTROL", entityId: orgId, dedupeKey: `AUDIT_CONTROL:${berlinDateKey(now)}`, at: now });
  return keys;
}

/** Monat, fuer den beim Lauf `now` ein Bericht faellig ist: der vorige Berliner Kalendermonat. */
export function reportMonth(now: Date): { periodKey: string; nextMonthStart: Date } {
  const { year, month } = berlinParts(now);
  const prev = month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };
  return { periodKey: `${prev.y}-${String(prev.m).padStart(2, "0")}`, nextMonthStart: berlinMidnight(year, month, 1) };
}

export async function refreshControls(orgId: string, options: RunControlsOptions = {}): Promise<{ overview: ControlOverview; report: boolean }> {
  const now = options.now ?? new Date();
  const [state, org] = await Promise.all([
    dbInternal.controlState.findUnique({ where: { orgId }, select: { notifiedJson: true } }),
    dbInternal.organization.findUniqueOrThrow({ where: { id: orgId }, select: { createdAt: true } }),
  ]);
  const overview = await runControls(orgId, { ...options, now });
  // Der Bericht zuerst: er ist der Nachweis und darf an keiner Meldung scheitern.
  const due = reportMonth(now);
  const report = org.createdAt < due.nextMonthStart && (await createControlReport(orgId, overview, { kind: "MONTHLY", periodKey: due.periodKey, actor: "scheduler", now })).created;
  const notified = await notifyNewActions(orgId, overview, keysOf(state?.notifiedJson), now);
  const data = { checkedAt: now, resultJson: JSON.stringify(overview.rows.map(({ key, state: s, count }) => ({ key, state: s, count }))), notifiedJson: JSON.stringify(notified) };
  await dbInternal.controlState.upsert({ where: { orgId }, create: { orgId, ...data }, update: data });
  return { overview, report };
}

/** Scheduler-Job `controls`: je Firma hoechstens alle sechs Stunden, zum Monatswechsel sofort. */
export async function runControlsJob(now: Date): Promise<{ checked: number; reports: number; failed: number }> {
  const orgs = await dbInternal.organization.findMany({ select: { id: true }, orderBy: { id: "asc" } });
  const out = { checked: 0, reports: 0, failed: 0 };
  for (const { id } of orgs) {
    try {
      const state = await dbInternal.controlState.findUnique({ where: { orgId: id }, select: { checkedAt: true } });
      const fresh = state !== null && now.getTime() - state.checkedAt.getTime() < CONTROL_INTERVAL_MS && state.checkedAt >= reportMonth(now).nextMonthStart;
      if (fresh) continue;
      const r = await refreshControls(id, { now });
      out.checked++;
      if (r.report) out.reports++;
    } catch (e) {
      out.failed++;
      console.error("controls-job: Kontrollen fehlgeschlagen", id, e instanceof Error ? e.message : e);
    }
  }
  return out;
}

/**
 * Rote Punkte fuer die Startseite: aus dem letzten Stand, nur diese kurz nachgerechnet (Erledigtes verschwindet sofort).
 * Was dort schon als eigener Punkt steht, zaehlt nicht mit.
 */
export async function openAuditActions(orgId: string, now: Date = new Date()): Promise<number> {
  const state = await dbInternal.controlState.findUnique({ where: { orgId }, select: { resultJson: true } });
  if (!state) return 0;
  let rows: { key: string; state: string }[] = [];
  try {
    rows = JSON.parse(state.resultJson) as typeof rows;
  } catch {
    return 0;
  }
  const onStartPage = keysWith("onStartPage");
  const red = rows.filter((r) => r.state === "ACTION" && !onStartPage.has(r.key)).map((r) => r.key);
  return red.length === 0 ? 0 : (await runControls(orgId, { now, only: red })).action;
}
