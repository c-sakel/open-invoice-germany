/**
 * Angemeldete Geräte. Jede Anmeldung legt eine Zeile an, das Cookie trägt ihre Kennung (`sid`). Fehlt die Zeile oder ist sie
 * abgelaufen, gilt das Cookie nicht mehr: Abmelden wirkt damit auch gegen ein kopiertes Cookie, und jedes Gerät lässt sich
 * einzeln abmelden. Passwort-, 2FA- und Rollenwechsel löschen alle Zeilen des Kontos (zusätzlich zu `pwc` und `sv` im Token).
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { recordAuditorLogin } from "@/domain/audit/auditor-log";
import { SESSION_MAX_AGE, createSessionToken } from "@/lib/auth/session";

export type SessionMethod = "PASSWORT" | "ZWEI_FAKTOR" | "PASSKEY";
export const SESSION_METHOD_LABELS: Record<SessionMethod, string> = { PASSWORT: "Passwort", ZWEI_FAKTOR: "Passwort und Code", PASSKEY: "Passkey" };

/** So oft wird „zuletzt aktiv“ höchstens geschrieben. */
const TOUCH_MS = 10 * 60_000;

export interface SessionMeta {
  device: string;
  ip?: string | null;
  /** Ohne Angabe: Passwort, bei aktiver Zwei-Faktor-Anmeldung Passwort und Code. */
  method?: SessionMethod;
  now?: Date;
}

/** Legt die Sitzung an und liefert das signierte Token für das Cookie. */
export async function openSession(userId: string, meta: SessionMeta): Promise<string> {
  const now = meta.now ?? new Date();
  const user = await dbInternal.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordChangedAt: true, sessionVersion: true, totpEnabledAt: true } });
  await dbInternal.userSession.deleteMany({ where: { userId, expiresAt: { lte: now } } });
  const row = await dbInternal.userSession.create({
    data: {
      userId,
      method: meta.method ?? (user.totpEnabledAt ? "ZWEI_FAKTOR" : "PASSWORT"),
      device: meta.device.slice(0, 80),
      ip: meta.ip?.slice(0, 64) ?? null,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + SESSION_MAX_AGE * 1000),
    },
    select: { id: true },
  });
  await recordAuditorLogin(userId, { device: meta.device, ip: meta.ip, method: meta.method ?? (user.totpEnabledAt ? "ZWEI_FAKTOR" : "PASSWORT"), now });
  return createSessionToken(userId, user.passwordChangedAt?.getTime() ?? null, user.sessionVersion, row.id);
}

/** Beendet alle Sitzungen eines Kontos; gehört in dieselbe Transaktion wie die auslösende Änderung. */
export async function endAllSessions(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.userSession.deleteMany({ where: { userId } });
}

/** Beendet eine Sitzung des eigenen Kontos. Eine fremde Kennung trifft nichts. */
export async function endSession(userId: string, sessionId: string): Promise<boolean> {
  return (await dbInternal.userSession.deleteMany({ where: { id: sessionId, userId } })).count === 1;
}

export async function endOtherSessions(userId: string, currentId: string): Promise<number> {
  return (await dbInternal.userSession.deleteMany({ where: { userId, id: { not: currentId } } })).count;
}

/** „Zuletzt aktiv“, höchstens alle zehn Minuten ein Schreibzugriff. */
export async function touchSession(sessionId: string, lastSeenAt: Date, now: Date = new Date()): Promise<void> {
  if (now.getTime() - lastSeenAt.getTime() < TOUCH_MS) return;
  await dbInternal.userSession.updateMany({ where: { id: sessionId }, data: { lastSeenAt: now } });
}

export interface SessionListItem {
  id: string;
  device: string;
  method: string;
  ip: string | null;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export async function listSessions(userId: string, currentId: string, now: Date = new Date()): Promise<SessionListItem[]> {
  const rows = await dbInternal.userSession.findMany({ where: { userId, expiresAt: { gt: now } }, orderBy: { lastSeenAt: "desc" } });
  return rows
    .map((r) => ({
      id: r.id,
      device: r.device,
      method: SESSION_METHOD_LABELS[r.method as SessionMethod] ?? r.method,
      ip: r.ip,
      createdAt: r.createdAt.toISOString(),
      lastSeenAt: r.lastSeenAt.toISOString(),
      current: r.id === currentId,
    }))
    .sort((a, b) => Number(b.current) - Number(a.current));
}
