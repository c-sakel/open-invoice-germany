"use client";

/**
 * Rolle des angemeldeten Kontos fuer die Oberflaeche: Knoepfe und Links ausblenden, die nichts bewirken wuerden.
 * Nur Anzeige. Die Rechte setzt der Proxy durch; ohne Provider (Tests, oeffentliche Seiten) wird nichts ausgeblendet.
 */
import { createContext, useContext, type ReactNode } from "react";
import { canAccess } from "@/lib/auth/access-routes";
import { canWrite, type Role } from "@/lib/auth/roles";

const RoleContext = createContext<Role>("INHABER");

export function RoleProvider({ role, children }: { role: Role; children: ReactNode }) {
  return <RoleContext.Provider value={role}>{children}</RoleContext.Provider>;
}

export function useRole(): Role {
  return useContext(RoleContext);
}

/** Darf das Konto etwas aendern? Fuer Bauteile, die nur aus einer Aktion bestehen: `if (!mayEdit) return null;`. */
export function useMayEdit(): boolean {
  return canWrite(useRole());
}

/** Zeigt den Inhalt nur, wenn die Rolle `href` oeffnen darf; ohne `href`, wenn sie ueberhaupt etwas aendern darf. */
export function IfAllowed({ href, children }: { href?: string; children: ReactNode }) {
  const role = useRole();
  return (href === undefined ? canWrite(role) : canAccess(role, href)) ? <>{children}</> : null;
}

/** Nur wenn die Rolle `href` NICHT oeffnen darf: sagt, wer weiterhilft, statt eines Knopfs, der nichts bewirkt. */
export function IfDenied({ href, children }: { href: string; children: ReactNode }) {
  return canAccess(useRole(), href) ? null : <>{children}</>;
}

/** Gegenstueck zu `IfAllowed`: nur fuer Konten, die nichts aendern duerfen (zum Beispiel Angaben statt eines Formulars). */
export function IfReadOnly({ children }: { children: ReactNode }) {
  return useMayEdit() ? null : <>{children}</>;
}
