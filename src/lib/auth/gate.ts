/**
 * Zentrale Rechte-Entscheidung je Anfrage: Stufe und Bereich der Anfrage gegen Rolle und Rechte des Kontos. Standard ist verboten: Seiten, Routen und Server-Aktionen ohne Eintrag darf nur
 * der Inhaber. Wird vom Proxy fuer jede Anfrage aufgerufen, von require-session.ts zusaetzlich in der Aktion selbst.
 */
import { actionNeed } from "@/lib/auth/access-actions";
import { isPage, routeNeed } from "@/lib/auth/access-routes";
import { resolveActionName } from "@/lib/auth/action-names";
import { allows, type Grant, type Need } from "@/lib/auth/roles";
import type { Viewer } from "@/lib/auth/server";

export { FORBIDDEN_MESSAGE, TOTP_MESSAGE } from "@/lib/auth/messages";

export type Verdict = "ok" | "forbidden" | "totp";

export interface GateRequest {
  method: string;
  pathname: string;
  /** Wert der Kopfzeile `next-action`; null, wenn sie fehlt. */
  actionId: string | null;
  /** Kopfzeile `x-action-forwarded`: Next.js reicht die Aktion intern an eine andere Seite weiter und gibt diese Seite nicht aus. */
  forwarded?: boolean;
}

/**
 * Alle Stufen, die eine Anfrage braucht. Eine Server-Aktion laeuft auf jedem Pfad, ihre Stufe kommt deshalb aus der Kennung.
 * Der Pfad zaehlt trotzdem mit: hinter ihm kann eine Route stehen, die die Kopfzeile ignoriert, oder eine Seite, die Next.js
 * mit dem Ergebnis der Aktion ausliefert.
 */
export function requiredAccess(req: GateRequest): Need[] {
  if (req.method.toUpperCase() !== "POST" || req.actionId === null) return [routeNeed(req.method, req.pathname)];
  const action = actionNeed(resolveActionName(req.actionId));
  if (!isPage(req.pathname)) return [action, routeNeed("POST", req.pathname)];
  return req.forwarded ? [action] : [action, routeNeed("GET", req.pathname)];
}

/** Nur die Aktion selbst (zweite Pruefung in require-session.ts, dort spielt der Pfad keine Rolle mehr). */
export function requiredActionAccess(actionId: string): Need {
  return actionNeed(resolveActionName(actionId));
}

export function judge(viewer: Grant & Pick<Viewer, "mustSetupTotp">, need: Need | readonly Need[]): Verdict {
  const all = "access" in need ? [need] : need;
  if (!all.every((n) => allows(viewer, n))) return "forbidden";
  if (viewer.mustSetupTotp && !all.every((n) => n.access === "self" || n.access === "public")) return "totp";
  return "ok";
}
