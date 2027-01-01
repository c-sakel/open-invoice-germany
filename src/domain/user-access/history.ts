/**
 * "Wer hat was getan": Verlauf eines Kontos aus dem Aenderungsprotokoll (ChangeLog) und dem Aktivitaetsprotokoll (ActivityLog).
 * Nur was, wann und woran; Inhalte der Aenderung stehen hier nicht. Beide Protokolle halten vieles doppelt fest: eine Aktivitaet
 * entfaellt, wenn dasselbe Ziel kurz davor oder danach schon im Aenderungsprotokoll steht.
 */
import { dbInternal } from "@/lib/db";
import { ACTIVITY_TYPES } from "@/domain/activity/log";
import { actionLabel } from "@/domain/changelog-view/describe";
import { CHANGE_TARGETS } from "@/domain/changelog-view/labels";
import { refKey, targetNames } from "@/domain/changelog-view/names";
import { viewedPath } from "@/domain/audit/auditor-log";
import { auditorViewLabels } from "@/domain/audit/auditor-view-label";

export interface UserEvent {
  id: string;
  at: string;
  /** Woran, z. B. "Rechnung"; null, wenn `did` schon alles sagt. */
  what: string | null;
  /** Nummer oder Name des Ziels, soweit es noch existiert. */
  target: string | null;
  /** z. B. "festgeschrieben" */
  did: string;
  href: string | null;
}

/** So nah beieinander gelten beide Protokolle als dasselbe Ereignis. */
const SAME_MS = 3_000;

/** Die Beschriftungen stehen sonst allein ("Bearbeitet"); hinter dem Ziel klein, soweit es ein einzelnes Taetigkeitswort ist. */
const activityText = (type: string): string => {
  const label = (ACTIVITY_TYPES as Record<string, string>)[type] ?? "Aktivität";
  return /^[A-ZÄÖÜ][a-zäöüß]+(t|en)$/.test(label) ? label[0]!.toLowerCase() + label.slice(1) : label;
};

export interface UserHistory {
  events: UserEvent[];
  /** Es gibt aeltere Eintraege (`before` = Zeitpunkt des letzten). */
  before: string | null;
}

export async function userHistory(orgId: string, userId: string, opts: { limit?: number; before?: Date | null } = {}): Promise<UserHistory> {
  const limit = opts.limit ?? 50;
  const at = opts.before ? { at: { lt: opts.before } } : {};
  // Abgewiesene Anmeldungen stehen mit Platzhalter-Akteur am Konto selbst.
  const [changes, activities] = await Promise.all([
    dbInternal.changeLog.findMany({ where: { orgId, actor: userId, ...at }, orderBy: [{ at: "desc" }, { id: "desc" }], take: limit + 1, select: { id: true, entity: true, entityId: true, action: true, at: true } }),
    dbInternal.activityLog.findMany({
      where: { orgId, OR: [{ actor: userId }, { entityType: "USER", entityId: userId }], ...at },
      orderBy: [{ at: "desc" }, { id: "desc" }],
      take: limit + 1,
      select: { id: true, entityType: true, entityId: true, type: true, at: true, dataJson: true },
    }),
  ]);
  const seen = new Map<string, number[]>();
  for (const c of changes) seen.set(c.entityId, [...(seen.get(c.entityId) ?? []), c.at.getTime()]);
  const fresh = activities.filter((a) => a.type === "AUDITOR_VIEW" || !(seen.get(a.entityId) ?? []).some((t) => Math.abs(t - a.at.getTime()) <= SAME_MS));
  const all = [
    ...changes.map((c) => ({ viewed: null, id: `c${c.id}`, at: c.at, entity: c.entity, entityId: c.entityId, what: CHANGE_TARGETS[c.entity]?.label ?? "Daten", did: actionLabel(c.action) })),
    ...fresh.map((a) => ({ id: a.id, at: a.at, entity: a.entityType, entityId: a.entityId, what: a.entityType === "USER" ? null : (CHANGE_TARGETS[a.entityType]?.label ?? null), did: activityText(a.type), viewed: a.type === "AUDITOR_VIEW" ? viewedPath(a.dataJson) : null })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  const page = all.slice(0, limit);
  const names = await targetNames(orgId, page.map((e) => ({ entity: e.entity, id: e.entityId })));
  const views = page.filter((e) => e.viewed !== null);
  const viewLabels = new Map((await auditorViewLabels(orgId, views.map((e) => e.viewed!))).map((label, i) => [views[i]!.id, label]));
  return {
    events: page.map((e) => {
      const name = names.get(refKey(e.entity, e.entityId)) ?? null;
      const path = CHANGE_TARGETS[e.entity]?.path;
      // Nur was es noch gibt, bekommt einen Link; bei Arten ohne Namen laesst sich das nicht sagen.
      return { id: e.id, at: e.at.toISOString(), what: e.what, did: viewLabels.has(e.id) ? `angesehen: ${viewLabels.get(e.id)}` : e.did, target: name, href: path && name ? path + e.entityId : null };
    }),
    before: all.length > limit ? page.at(-1)!.at.toISOString() : null,
  };
}
