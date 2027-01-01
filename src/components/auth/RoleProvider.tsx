"use client";

/**
 * Rolle und Rechte des angemeldeten Kontos fuer die Oberflaeche: Knoepfe und Links ausblenden, die nichts bewirken wuerden.
 * Nur Anzeige. Die Rechte setzt der Proxy durch; ohne Provider (Tests, oeffentliche Seiten) wird nichts ausgeblendet.
 */
import { usePathname } from "next/navigation";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { AreaRights, Scope } from "@/lib/auth/areas";
import { canAccess, pageScope } from "@/lib/auth/access-routes";
import { ROLE_RIGHTS, canWrite, type Grant, type Role } from "@/lib/auth/roles";

interface RoleState extends Grant {
  /** Bereich der offenen Seite; null = keine Zuordnung, dann zaehlt irgendein Bereich. */
  scope: Scope | null;
}

const RoleContext = createContext<RoleState>({ role: "INHABER", rights: ROLE_RIGHTS.INHABER, scope: null });

interface Props {
  role: Role;
  /** Eigene Rechte des Kontos; ohne Angabe gilt die Vorlage der Rolle. */
  rights?: AreaRights;
  children: ReactNode;
}

export function RoleProvider({ role, rights = ROLE_RIGHTS[role], scope = null, children }: Props & { scope?: Scope | null }) {
  const value = useMemo(() => ({ role, rights, scope }), [role, rights, scope]);
  return <RoleContext.Provider value={value}>{children}</RoleContext.Provider>;
}

/** Wie `RoleProvider`, kennt zusaetzlich den Bereich der offenen Seite (Root-Layout). */
export function PageRoleProvider(props: Props) {
  const pathname = usePathname();
  return <RoleProvider {...props} scope={pageScope(pathname ?? "/")} />;
}

export function useRole(): Role {
  return useContext(RoleContext).role;
}

/** Rolle samt Rechten, fuer `canAccess(grant, href)` und `canWrite(grant, "BANK")`. */
export function useGrant(): Grant {
  return useContext(RoleContext);
}

/**
 * Darf das Konto hier etwas aendern? Ohne Angabe zaehlt der Bereich der offenen Seite. Fuer Bauteile, die nur aus einer Aktion
 * bestehen: `if (!mayEdit) return null;`.
 */
export function useMayEdit(...scope: Scope): boolean {
  const grant = useContext(RoleContext);
  return canWrite(grant, ...(scope.length > 0 ? scope : (grant.scope ?? [])));
}

/** Zeigt den Inhalt nur, wenn das Konto `href` oeffnen darf; ohne `href`, wenn es hier (oder in `scope`) etwas aendern darf. */
export function IfAllowed({ href, scope = [], children }: { href?: string; scope?: Scope; children: ReactNode }) {
  const grant = useGrant();
  const mayEdit = useMayEdit(...scope);
  const ok = href === undefined ? mayEdit : canAccess(grant, href) && (scope.length === 0 || mayEdit);
  return ok ? <>{children}</> : null;
}

/** Nur wenn das Konto `href` NICHT oeffnen darf: sagt, wer weiterhilft, statt eines Knopfs, der nichts bewirkt. */
export function IfDenied({ href, children }: { href: string; children: ReactNode }) {
  return canAccess(useGrant(), href) ? null : <>{children}</>;
}

/** Gegenstueck zu `IfAllowed`: nur fuer Konten, die hier nichts aendern duerfen (zum Beispiel Angaben statt eines Formulars). */
export function IfReadOnly({ children }: { children: ReactNode }) {
  return useMayEdit() ? null : <>{children}</>;
}
