/**
 * Protokoll des Pruefzugangs: jede geoeffnete Seite und Datei (Verlauf des Kontos), jede Anmeldung zusaetzlich im verketteten
 * Aenderungsprotokoll. Das Protokoll haelt den Aufruf nie auf.
 */
import { dbInternal } from "@/lib/db";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { describeError } from "@/lib/safe-error";

/** Hilfsdateien der PDF-Anzeige und das eigene Konto zaehlen nicht als Einsicht. */
const SKIP = ["/api/pdf-assets/", "/einstellungen/konto", "/kein-zugriff"];

const orgOf = async (): Promise<string | null> => (await dbInternal.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } }))?.id ?? null;

/** Vorladen durch den Browser ist kein Aufruf. */
const isPrefetch = (h: Pick<Headers, "get">): boolean => h.get("next-router-prefetch") !== null || (h.get("sec-purpose") ?? h.get("purpose") ?? "").includes("prefetch");

export async function logAuditorView(userId: string, method: string, pathname: string, query: URLSearchParams, headers: Pick<Headers, "get">): Promise<void> {
  if (method !== "GET" || SKIP.some((p) => pathname.startsWith(p)) || isPrefetch(headers)) return;
  try {
    const orgId = await orgOf();
    if (orgId === null) return;
    const search = new URLSearchParams(query);
    search.delete("_rsc");
    const path = `${pathname}${search.size > 0 ? `?${search}` : ""}`.slice(0, 500);
    await logActivity(dbInternal, { orgId, entityType: "USER", entityId: userId, type: "AUDITOR_VIEW", actor: userId, data: { path } });
  } catch (e) {
    console.error("Prüferzugang: Aufruf nicht protokolliert:", describeError(e));
  }
}

/** Anmeldung eines Pruefzugangs; fuer andere Rollen geschieht nichts. */
export async function recordAuditorLogin(userId: string, meta: { device: string; ip?: string | null; method: string; now: Date }): Promise<void> {
  const user = await dbInternal.user.findUnique({ where: { id: userId }, select: { role: true, email: true, orgId: true } });
  if (user?.role !== "PRUEFUNG") return;
  const orgId = user.orgId ?? (await orgOf());
  if (orgId === null) return;
  await withChangeLogRetry(() =>
    dbInternal.$transaction((tx) =>
      appendChangeLog(tx, { orgId, entity: "USER", entityId: userId, action: "AUDITOR_LOGIN", actor: userId, at: meta.now, diff: { email: user.email, device: meta.device.slice(0, 80), ip: meta.ip?.slice(0, 64) ?? null, method: meta.method } }),
    ),
  );
}

export interface AuditorView {
  id: string;
  at: string;
  path: string;
}

/** Zuletzt geoeffnete Seiten und Dateien eines Pruefzugangs. */
export async function listAuditorViews(orgId: string, userId: string, limit = 50): Promise<{ rows: AuditorView[]; total: number }> {
  const where = { orgId, entityType: "USER", entityId: userId, type: "AUDITOR_VIEW" };
  const [rows, total] = await Promise.all([
    dbInternal.activityLog.findMany({ where, orderBy: [{ at: "desc" }, { id: "desc" }], take: limit, select: { id: true, at: true, dataJson: true } }),
    dbInternal.activityLog.count({ where }),
  ]);
  return { rows: rows.map((r) => ({ id: r.id, at: r.at.toISOString(), path: viewedPath(r.dataJson) })), total };
}

/** Adresse aus dem Protokolleintrag. */
export function viewedPath(json: string | null): string {
  try {
    const v = (JSON.parse(json ?? "{}") as { path?: unknown }).path;
    return typeof v === "string" ? v : "";
  } catch {
    return "";
  }
}
