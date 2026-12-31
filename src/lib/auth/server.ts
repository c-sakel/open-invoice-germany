/** Server-seitige Session-Helfer (Cookies via next/headers — Node-Runtime). */
import { cookies, headers } from "next/headers";
import { cache } from "react";
import { dbInternal } from "@/lib/db";
import { accessEnded } from "./access-ended";
import { isSecureRequest } from "./cookie-secure";
import { parseRole, type Role } from "./roles";
import {
  MFA_COOKIE,
  MFA_MAX_AGE,
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  createPendingMfaToken,
  createSessionToken,
  verifyPendingMfaToken,
  verifySessionToken,
} from "./session";

/** Wer gerade anfragt. Kommt je Anfrage aus der Datenbank, nie aus dem Token. */
export interface Viewer {
  id: string;
  role: Role;
  /** 2FA ist Pflicht, aber noch nicht eingerichtet: bis dahin nur das eigene Konto. */
  mustSetupTotp: boolean;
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
 * Ebenso endet die Sitzung sofort bei Sperre, Ablauf, Rollenwechsel (`sessionVersion`), unbekannter Rolle und bei einem
 * Konto, das zu einem anderen als dem eingerichteten Unternehmen gehoert.
 */
export async function viewerFromToken(token: string | undefined | null, now: Date = new Date()): Promise<Viewer | null> {
  const session = await verifySessionToken(token);
  if (!session) return null;
  const user = await dbInternal.user.findUnique({
    where: { id: session.uid },
    select: { passwordChangedAt: true, orgId: true, role: true, blockedAt: true, accessExpiresAt: true, sessionVersion: true, totpRequired: true, totpEnabledAt: true },
  });
  if (!user) return null;
  const dbPwc = user.passwordChangedAt?.getTime() ?? null;
  if (session.pwc !== dbPwc || session.sv !== user.sessionVersion) return null;
  if (accessEnded(user, now)) return null;
  const role = parseRole(user.role);
  if (!role) return null;
  if (user.orgId !== null) {
    const org = await dbInternal.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
    if (org?.id !== user.orgId) return null;
  }
  return { id: session.uid, role, mustSetupTotp: user.totpRequired && user.totpEnabledAt === null };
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
 * Setzt das Session-Cookie fuer den aktuellen Browser. Liest `User.passwordChangedAt`
 * frisch aus der DB und bettet es als `pwc` ins Token ein (Task 9) — dieselbe Signatur
 * wie vor Task 9 (EIN Pflichtparameter), Aufrufer (`/api/auth/login`, `/api/auth/setup`)
 * bleiben unveraendert; die Passwortwechsel-Route ruft sie nach dem Schreiben des neuen
 * `passwordChangedAt`-Werts erneut auf, damit NUR der aktuelle Browser ein zum neuen Wert
 * passendes Cookie erhaelt — jede andere Sitzung traegt noch den alten `pwc` und wird
 * beim naechsten Zugriff ueber `userIdFromToken` verworfen.
 */
export async function setSession(userId: string): Promise<void> {
  const user = await dbInternal.user.findUnique({ where: { id: userId }, select: { passwordChangedAt: true, sessionVersion: true } });
  const pwc = user?.passwordChangedAt?.getTime() ?? null;
  const token = await createSessionToken(userId, pwc, user?.sessionVersion ?? 0);
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(await headers()),
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

export async function clearSession(): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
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
