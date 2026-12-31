/**
 * Zentrale Rechte-Entscheidung je Anfrage. Standard ist verboten: Seiten, Routen und Server-Aktionen ohne Eintrag darf nur
 * der Inhaber. Wird vom Proxy fuer jede Anfrage aufgerufen, von require-session.ts zusaetzlich in der Aktion selbst.
 */
import { actionAccess } from "@/lib/auth/access-actions";
import { isPage, routeAccess } from "@/lib/auth/access-routes";
import { resolveActionName } from "@/lib/auth/action-names";
import { allows, type Access } from "@/lib/auth/roles";
import type { Viewer } from "@/lib/auth/server";

export const FORBIDDEN_MESSAGE = "Dafür hast du keine Rechte. Frag den Inhaber, wenn du mehr Zugriff brauchst.";
export const TOTP_MESSAGE = "Bitte zuerst die Zwei-Faktor-Anmeldung einrichten (Einstellungen, Konto).";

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
export function requiredAccess(req: GateRequest): Access[] {
  if (req.method.toUpperCase() !== "POST" || req.actionId === null) return [routeAccess(req.method, req.pathname)];
  const action = actionAccess(resolveActionName(req.actionId));
  if (!isPage(req.pathname)) return [action, routeAccess("POST", req.pathname)];
  return req.forwarded ? [action] : [action, routeAccess("GET", req.pathname)];
}

/** Nur die Aktion selbst (zweite Pruefung in require-session.ts, dort spielt der Pfad keine Rolle mehr). */
export function requiredActionAccess(actionId: string): Access {
  return actionAccess(resolveActionName(actionId));
}

export function judge(viewer: Pick<Viewer, "role" | "mustSetupTotp">, access: Access | readonly Access[]): Verdict {
  const all = typeof access === "string" ? [access] : access;
  if (!all.every((a) => allows(viewer.role, a))) return "forbidden";
  if (viewer.mustSetupTotp && !all.every((a) => a === "self" || a === "public")) return "totp";
  return "ok";
}
