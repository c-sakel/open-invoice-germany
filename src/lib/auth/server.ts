/** Server-seitige Session-Helfer (Cookies via next/headers — Node-Runtime). */
import { cookies, headers } from "next/headers";
import { cache } from "react";
import { dbInternal } from "@/lib/db";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { endSession, openSession, type SessionMethod } from "@/domain/auth/sessions";
import { accessEnded } from "./access-ended";
import type { AuditorYears } from "./auditor";
import { isSecureRequest } from "./cookie-secure";
import { deviceName } from "./device-name";
import { parseRole, type Role } from "./roles";
import {
  MFA_COOKIE,
  MFA_MAX_AGE,
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  createPendingMfaToken,
  verifyPendingMfaToken,
  verifySessionToken,
} from "./session";

/** Wer gerade anfragt. Kommt je Anfrage aus der Datenbank, nie aus dem Token. */
export interface Viewer {
  id: string;
  role: Role;
  /** 2FA ist Pflicht, aber noch nicht eingerichtet: bis dahin nur das eigene Konto. */
  mustSetupTotp: boolean;
  /** Nur beim Pruefzugang: die Jahre, die das Konto sehen darf. */
  auditYears: AuditorYears | null;
  /** Zeile in `UserSession` (Angemeldete Geräte). */
  sessionId: string;
  lastSeenAt: Date;
}

/**
 * Kernpruefung OHNE `next/headers`-Abhaengigkeit (Task 9, R12) — dadurch direkt testbar
 * (next/headers#cookies() funktioniert nur innerhalb eines echten Next-Request-Kontexts,
 * siehe test/integration/login-route.test.ts). Verwirft eine Sitzung, deren Token-`pwc`
 * nicht mehr zum aktuellen `User.passwordChangedAt` passt — ein Passwortwechsel entwertet
 * damit sofort jede ANDERE Sitzung. Alt-Token ohne `pwc` (vor Task 9 ausgestellt) gelten weiter,
 * solange `passwordChangedAt` noch NULL ist (kein Abbruch bestehender Sitzungen beim
 * Deploy).
 *
 * Ebenso endet die Sitzung sofort beim Abmelden (Zeile in `UserSession`), bei Sperre, Ablauf, Rollenwechsel (`sessionVersion`), unbekannter Rolle und bei einem
 * Konto, das zu einem anderen als dem eingerichteten Unternehmen gehoert.
 */
export async function viewerFromToken(token: string | undefined | null, now: Date = new Date()): Promise<Viewer | null> {
  const session = await verifySessionToken(token);
  if (!session?.sid) return null;
  const row = await dbInternal.userSession.findUnique({
    where: { id: session.sid },
    select: {
      userId: true,
      expiresAt: true,
      lastSeenAt: true,
      user: { select: { passwordChangedAt: true, orgId: true, role: true, blockedAt: true, accessExpiresAt: true, sessionVersion: true, totpRequired: true, totpEnabledAt: true, auditFromYear: true, auditToYear: true } },
    },
  });
  // Abgemeldet, anderes Konto oder abgelaufen.
  if (!row || row.userId !== session.uid || row.expiresAt.getTime() <= now.getTime()) return null;
  const { user } = row;
  const dbPwc = user.passwordChangedAt?.getTime() ?? null;
  if (session.pwc !== dbPwc || session.sv !== user.sessionVersion) return null;
  if (accessEnded(user, now)) return null;
  const role = parseRole(user.role);
  if (!role) return null;
  const auditYears = role === "PRUEFUNG" && user.auditFromYear !== null && user.auditToYear !== null ? { from: user.auditFromYear, to: user.auditToYear } : null;
  // Ein Pruefzugang ohne Jahre haette keine Grenze und gilt deshalb gar nicht.
  if (role === "PRUEFUNG" && auditYears === null) return null;
  if (user.orgId !== null) {
    const org = await dbInternal.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
    if (org?.id !== user.orgId) return null;
  }
  return { id: session.uid, role, auditYears, mustSetupTotp: user.totpRequired && user.totpEnabledAt === null, sessionId: session.sid, lastSeenAt: row.lastSeenAt };
}

export async function userIdFromToken(token: string | undefined | null): Promise<string | null> {
  return (await viewerFromToken(token))?.id ?? null;
}

/** `cache()` dedupliziert pro Request-Renderdurchlauf (Muster: `src/domain/settings/
 *  brand.ts#getOrgAndBrand`) — ohne sie wuerde JEDER Aufruf (Root-Layout UND die jeweilige
 *  Seite/Route) einen eigenen `User`-Lookup ausloesen. */
export const getViewer = cache(async (): Promise<Viewer | null> => {
  const store = await cookies();
  return viewerFromToken(store.get(SESSION_COOKIE)?.value);
});

export async function getCurrentUserId(): Promise<string | null> {
  return (await getViewer())?.id ?? null;
}

/**
 * Meldet den aktuellen Browser an: neue Zeile in `UserSession`, neues Cookie. Eine vorherige Sitzung desselben Browsers endet
 * dabei. Nach einer Passwort- oder 2FA-Änderung ruft die Route sie erneut auf, damit nur dieser Browser angemeldet bleibt.
 */
export async function setSession(userId: string, method?: SessionMethod): Promise<void> {
  const store = await cookies();
  const head = await headers();
  await endCookieSession(store.get(SESSION_COOKIE)?.value);
  const token = await openSession(userId, { device: deviceName(head.get("user-agent")), ip: clientIpFromHeaders(head), method });
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(head),
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

async function endCookieSession(token: string | undefined): Promise<void> {
  const session = await verifySessionToken(token);
  if (session?.sid) await endSession(session.uid, session.sid);
}

/** Abmelden: beendet die Sitzung auf dem Server (auch für eine Kopie des Cookies) und löscht das Cookie. */
export async function clearSession(): Promise<void> {
  const store = await cookies();
  await endCookieSession(store.get(SESSION_COOKIE)?.value);
  store.set(SESSION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
}

const PASSKEY_COOKIE = "oig_passkey";

/** Bindet eine offene Passkey-Abfrage an diesen Browser. */
export async function setPasskeyChallenge(id: string): Promise<void> {
  (await cookies()).set(PASSKEY_COOKIE, id, { httpOnly: true, sameSite: "strict", secure: isSecureRequest(await headers()), path: "/api", maxAge: MFA_MAX_AGE });
}

/** Liest die offene Abfrage und löscht das Cookie (einmalig). */
export async function takePasskeyChallenge(): Promise<string | undefined> {
  const store = await cookies();
  const id = store.get(PASSKEY_COOKIE)?.value;
  store.set(PASSKEY_COOKIE, "", { httpOnly: true, sameSite: "strict", secure: isSecureRequest(await headers()), path: "/api", maxAge: 0 });
  return id;
}

/**
 * Zwischen-Cookie fuer den zweiten Faktor (Phase 17d): nach richtigem Passwort, vor dem
 * Code. Kein Sitzungscookie. SameSite=Strict: der zweite Schritt ist eine Same-Site-Navigation
 * bzw. ein Same-Origin-Fetch von /login aus; ein fremder Kontext braucht das Cookie nie. Pfad "/" — es wird von der Seite /login/zweiter-faktor UND der
 * Route /api/auth/second-factor gelesen, beide haben nur "/" als gemeinsames Praefix.
 */
export async function setPendingMfa(userId: string): Promise<void> {
  const user = await dbInternal.user.findUnique({ where: { id: userId }, select: { passwordChangedAt: true } });
  const pwc = user?.passwordChangedAt?.getTime() ?? null;
  const token = await createPendingMfaToken(userId, pwc);
  const store = await cookies();
  store.set(MFA_COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: isSecureRequest(await headers()),
    path: "/",
    maxAge: MFA_MAX_AGE,
  });
}

export async function readPendingMfa(): Promise<{ uid: string; pwc: number | null } | null> {
  const store = await cookies();
  return verifyPendingMfaToken(store.get(MFA_COOKIE)?.value);
}

export async function clearPendingMfa(): Promise<void> {
  const store = await cookies();
  store.set(MFA_COOKIE, "", { httpOnly: true, sameSite: "strict", secure: isSecureRequest(await headers()), path: "/", maxAge: 0 });
}
