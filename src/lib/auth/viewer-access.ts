/**
 * Das angemeldete Konto samt Rechten je Bereich. Die Sitzung selbst prueft server.ts, hier kommt nur dazu, was das Konto darf.
 * Die Rechte werden je Anfrage aus der Datenbank gelesen: eine Aenderung wirkt sofort, auch in offenen Sitzungen.
 */
import { cookies, headers } from "next/headers";
import { cache } from "react";
import type { Area, Scope } from "@/lib/auth/areas";
import { canRead, canWrite, toGrant, type Grant, type Role } from "@/lib/auth/roles";
import { viewerFromToken, type Viewer } from "@/lib/auth/server";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { loadStoredRights } from "@/domain/user-access/rights";

export interface AccessViewer extends Viewer, Grant {}

export async function accessViewerFromToken(token: string | undefined | null): Promise<AccessViewer | null> {
  const viewer = await viewerFromToken(token);
  if (!viewer) return null;
  const rights = viewer.role === "INDIVIDUELL" ? await loadStoredRights(viewer.id) : toGrant(viewer.role).rights;
  return { ...viewer, rights };
}

export const getAccessViewer = cache(async (): Promise<AccessViewer | null> => accessViewerFromToken((await cookies()).get(SESSION_COOKIE)?.value));

export interface PageRights {
  read: (...scope: Scope) => boolean;
  write: (...scope: Scope) => boolean;
  /** Interne Notizen und Aufgaben; beim Pruefzugang nicht. */
  internal: boolean;
  /** Inhaber: Seiten und Hinweise, die nur ihn angehen. */
  owner: boolean;
  /** Erst fragen, dann laden: gesperrte Daten werden gar nicht erst gelesen. */
  ifRead: <T>(area: Area, load: () => Promise<T>) => Promise<T | null>;
}

/**
 * Fuer Seiten, die Daten mehrerer Bereiche zeigen (Startseite, Kundenseite, Suche). Der Proxy entscheidet, wer die Seite oeffnen
 * darf; was darauf aus anderen Bereichen steht, fragt die Seite hiermit ab. Ohne Anmeldung ist alles gesperrt.
 */
export function rightsFor(viewer: Role | Grant | null): PageRights {
  const read = (...scope: Scope): boolean => viewer !== null && canRead(viewer, ...scope);
  return { read, internal: viewer !== null && toGrant(viewer).role !== "PRUEFUNG", owner: viewer !== null && toGrant(viewer).role === "INHABER", write: (...scope) => viewer !== null && canWrite(viewer, ...scope), ifRead: async (area, load) => (read(area) ? load() : null) };
}

/** Beleg fuer die Anzeige ohne seine internen Notizen, wenn das Konto sie nicht sehen darf. Vor jeder Weitergabe an die Oberflaeche. */
export function withoutInternal<T extends object, K extends keyof T>(may: Pick<PageRights, "internal">, row: T, ...keys: K[]): T {
  return may.internal ? row : { ...row, ...Object.fromEntries(keys.map((k) => [k, null])) };
}

/** Ausserhalb einer Anfrage (Skripte, Tests, Hintergrundlauf) gibt es kein Konto und damit nichts einzuschraenken. */
async function insideRequest(): Promise<boolean> {
  try {
    await headers();
    return true;
  } catch (e) {
    // Next.js bricht damit das Vorrendern ab; das ist keine fehlende Anfrage.
    if (e instanceof Error && "digest" in e) throw e;
    return false;
  }
}

export async function pageRights(): Promise<PageRights> {
  return rightsFor((await insideRequest()) ? await getAccessViewer() : "INHABER");
}
