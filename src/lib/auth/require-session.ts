/**
 * Anmeldepflicht fuer Server-Aktionen. Server-Aktionen sind per POST mit Next-Action-Header auch ueber Pfade
 * erreichbar, die der Proxy oeffentlich laesst; sie pruefen die Sitzung daher selbst. Ohne gueltige Sitzung wird mit
 * festem Fehler abgebrochen, nie als "system" weitergemacht.
 */
import { cookies, headers } from "next/headers";
import { ACTION_HEADER } from "@/lib/auth/action-names";
import { FORBIDDEN_MESSAGE, TOTP_MESSAGE, judge, requiredActionAccess } from "@/lib/auth/gate";
import type { Scope } from "@/lib/auth/areas";
import { canWrite, type Access } from "@/lib/auth/roles";
import { getCurrentUserId } from "@/lib/auth/server";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { accessViewerFromToken, type AccessViewer } from "@/lib/auth/viewer-access";
import { getActiveOrg } from "@/lib/org";

export class AuthRequiredError extends Error {
  readonly code = "FORBIDDEN";
  constructor() {
    super("Nicht angemeldet.");
    this.name = "AuthRequiredError";
  }
}

/** Angemeldet, aber die Rolle erlaubt die Aktion nicht. */
export class AccessDeniedError extends AuthRequiredError {
  constructor(message: string) {
    super();
    this.message = message;
    this.name = "AccessDeniedError";
  }
}

/** Kopfzeilen der laufenden Anfrage; null ausserhalb einer Anfrage (Skripte, Tests). */
async function requestHeaders(): Promise<Pick<Headers, "get"> | null> {
  try {
    return await headers();
  } catch {
    return null;
  }
}

async function currentViewer(): Promise<AccessViewer> {
  const viewer = await accessViewerFromToken((await cookies()).get(SESSION_COOKIE)?.value);
  if (!viewer) throw new AuthRequiredError();
  return viewer;
}

/**
 * Zweite Pruefung der Rechte in der Server-Aktion selbst (die erste macht der Proxy fuer jede Anfrage). `level` ist die Stufe
 * der Aktion, die hier prueft. Der Test access-coverage.test.ts verlangt, dass sie zur Liste in access-actions.ts passt.
 */
async function assertActionAllowed(level: Access | undefined): Promise<void> {
  const actionId = (await requestHeaders())?.get(ACTION_HEADER) ?? null;
  // Routen ohne Aktions-Kopfzeile hat der Proxy eingestuft; Skripte und Tests haben keine Anfrage.
  if (actionId === null) return;
  const viewer = await currentViewer();
  const need = requiredActionAccess(actionId);
  const verdict = judge(viewer, [need, { access: level ?? "work", scope: need.scope }]);
  if (verdict !== "ok") throw new AccessDeniedError(verdict === "totp" ? TOTP_MESSAGE : FORBIDDEN_MESSAGE);
}

/**
 * Liefert die Id des angemeldeten Nutzers oder wirft AuthRequiredError; prueft in Server-Aktionen auch die Rolle.
 * `level`: Stufe der aufrufenden Aktion, ohne Angabe "work". Inhaber-Aktionen muessen "owner" angeben.
 */
export async function requireSessionActor(level?: Access): Promise<string> {
  await assertActionAllowed(level);
  const id = await getCurrentUserId();
  if (id === null) throw new AuthRequiredError();
  return id;
}

/**
 * Fuer Aktionen und Routen, deren Bereich erst aus den Daten folgt (Anhang an Rechnung oder Kunde, Kostenstelle an Rechnung
 * oder Beleg): bearbeiten im genannten Bereich. Ausserhalb einer Anfrage (Skripte, Tests) gibt es kein Konto zu pruefen.
 */
export async function requireEditScope(...scope: Scope): Promise<void> {
  if ((await requestHeaders()) === null) return;
  if (!canWrite(await currentViewer(), ...scope)) throw new AccessDeniedError(FORBIDDEN_MESSAGE);
}

/** Wie getActiveOrg, aber nur mit gueltiger Sitzung; `level` wie bei requireSessionActor. */
export async function requireActionOrg(level?: Access): Promise<Awaited<ReturnType<typeof getActiveOrg>>> {
  await requireSessionActor(level);
  return getActiveOrg();
}

/** Feste 401-Antwort fuer API-Routen, wenn der Proxy umgangen wurde und keine Sitzung vorliegt. */
export function authRequiredResponse(): Response {
  return Response.json({ error: "Nicht angemeldet." }, { status: 401, headers: { "Cache-Control": "no-store" } });
}
