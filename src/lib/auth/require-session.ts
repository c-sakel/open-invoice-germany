/**
 * Anmeldepflicht fuer Server-Aktionen. Server-Aktionen sind per POST mit Next-Action-Header auch ueber Pfade
 * erreichbar, die der Proxy oeffentlich laesst; sie pruefen die Sitzung daher selbst. Ohne gueltige Sitzung wird mit
 * festem Fehler abgebrochen, nie als "system" weitergemacht.
 */
import { cookies, headers } from "next/headers";
import { ACTION_HEADER } from "@/lib/auth/action-names";
import { FORBIDDEN_MESSAGE, TOTP_MESSAGE, judge, requiredActionAccess } from "@/lib/auth/gate";
import { getCurrentUserId, viewerFromToken } from "@/lib/auth/server";
import { SESSION_COOKIE } from "@/lib/auth/session";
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

/**
 * Zweite Pruefung der Rechte in der Server-Aktion selbst (die erste macht der Proxy fuer jede Anfrage): greift auch dann,
 * wenn eine Anfrage am Proxy vorbeikommt. Stufe und Rolle kommen aus derselben Quelle.
 */
async function assertActionAllowed(): Promise<void> {
  const actionId = (await requestHeaders())?.get(ACTION_HEADER) ?? null;
  if (actionId === null) return;
  const viewer = await viewerFromToken((await cookies()).get(SESSION_COOKIE)?.value);
  if (!viewer) throw new AuthRequiredError();
  const verdict = judge(viewer, requiredActionAccess(actionId));
  if (verdict !== "ok") throw new AccessDeniedError(verdict === "totp" ? TOTP_MESSAGE : FORBIDDEN_MESSAGE);
}

/** Liefert die Id des angemeldeten Nutzers oder wirft AuthRequiredError; prueft in Server-Aktionen auch die Rolle. */
export async function requireSessionActor(): Promise<string> {
  await assertActionAllowed();
  const id = await getCurrentUserId();
  if (id === null) throw new AuthRequiredError();
  return id;
}

/** Wie getActiveOrg, aber nur mit gueltiger Sitzung. */
export async function requireActionOrg(): Promise<Awaited<ReturnType<typeof getActiveOrg>>> {
  await requireSessionActor();
  return getActiveOrg();
}

/** Feste 401-Antwort fuer API-Routen, wenn der Proxy umgangen wurde und keine Sitzung vorliegt. */
export function authRequiredResponse(): Response {
  return Response.json({ error: "Nicht angemeldet." }, { status: 401, headers: { "Cache-Control": "no-store" } });
}
