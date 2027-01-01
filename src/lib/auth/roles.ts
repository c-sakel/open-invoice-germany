/**
 * Rollen und Zugriffsstufen. Reine Daten ohne Datenbank und ohne Next.js, damit Oberflaeche, Proxy und Tests dieselbe
 * Quelle nutzen. Jede Seite, Route und Server-Aktion hat genau eine Stufe (access-routes.ts, access-actions.ts) und gehoert
 * zu einem Arbeitsbereich (access-areas.ts).
 *
 * Eine Rolle ist eine feste Vorlage mit einer Stufe je Bereich (areas.ts). Nur `INDIVIDUELL` hat eigene, je Konto gespeicherte
 * Rechte (src/domain/user-access/rights.ts); fehlen sie, darf das Konto nichts.
 */
import { ANY_AREA, AREAS, AREA_LABELS, NO_RIGHTS, hasScope, rightsOf, type AreaRights, type Scope } from "@/lib/auth/areas";

export const ROLES = ["INHABER", "MITARBEIT", "STEUERBUERO", "ZEITEN", "PRUEFUNG", "INDIVIDUELL"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  INHABER: "Inhaber",
  MITARBEIT: "Mitarbeit",
  STEUERBUERO: "Steuerbüro",
  ZEITEN: "Nur Zeiten",
  PRUEFUNG: "Betriebsprüfung",
  INDIVIDUELL: "Eigene Auswahl",
};

export const ROLE_HINTS: Record<Role, string> = {
  INHABER: "Darf alles, auch Benutzer, Zugangsdaten und Einstellungen ändern.",
  MITARBEIT: "Schreibt Rechnungen, erfasst Belege, Kunden und Zahlungen. Keine wichtigen Einstellungen.",
  STEUERBUERO: "Darf nur ansehen und herunterladen. Kann nichts ändern und nichts verschicken.",
  ZEITEN: "Erfasst Stunden auf Projekte. Sieht keine Rechnungen, Belege und Kontoumsätze.",
  PRUEFUNG: "Für die Prüfung durch das Finanzamt: nur ansehen und herunterladen, begrenzt auf die Jahre der Prüfung. Keine Einstellungen, keine internen Notizen.",
  INDIVIDUELL: "Du legst für jeden Bereich selbst fest, was die Person darf.",
};

/** Stufe je Bereich und Rolle. `Mitarbeit` und `Steuerbüro` duerfen genau, was sie vor den Bereichen durften. */
export const ROLE_RIGHTS: Record<Role, AreaRights> = {
  INHABER: rightsOf("WRITE"),
  MITARBEIT: rightsOf("WRITE", { EINSTELLUNGEN: "NONE" }),
  STEUERBUERO: rightsOf("READ", { EINSTELLUNGEN: "NONE" }),
  ZEITEN: rightsOf("NONE", { PROJEKTE: "WRITE" }),
  // Zusaetzlich gilt die Positivliste in auditor.ts.
  PRUEFUNG: rightsOf("READ", { EINSTELLUNGEN: "NONE" }),
  INDIVIDUELL: NO_RIGHTS,
};

/**
 * public: ohne Anmeldung; self: jedes angemeldete Konto (nur eigene Kontodaten); read: ansehen und herunterladen im Bereich;
 * work: bearbeiten im Bereich; owner: nur Inhaber. Was keine Stufe oder keinen Bereich hat, gilt als `owner`.
 */
export type Access = "public" | "self" | "read" | "work" | "owner";

/** Was ein Konto darf: Rolle und Stufe je Bereich. */
export interface Grant {
  role: Role;
  rights: AreaRights;
}

/** Stufe und Bereich, die eine Seite, Route oder Aktion verlangt. */
export interface Need {
  access: Access;
  scope: Scope;
  /** Steht die Seite oder der Download auf der Positivliste des Pruefzugangs (auditor.ts)? Ohne Angabe zaehlt nur der Bereich. */
  auditor?: boolean;
}

export const OWNER_ONLY: Need = { access: "owner", scope: [] };

/** Ein Satz zu den Rechten: bei festen Rollen deren Beschreibung, sonst die freigegebenen Bereiche. */
export function describeGrant({ role, rights }: Grant): string {
  if (role !== "INDIVIDUELL") return ROLE_HINTS[role];
  const list = (level: "READ" | "WRITE") => AREAS.filter((a) => rights[a] === level).map((a) => AREA_LABELS[a]).join(", ");
  const [edit, view] = [list("WRITE"), list("READ")];
  return [edit && `Bearbeiten: ${edit}.`, view && `Nur ansehen: ${view}.`].filter(Boolean).join(" ") || "Noch kein Bereich freigegeben.";
}

/** Unbekannter Text aus der Datenbank ist keine Rolle (und hat damit keine Rechte). */
export function parseRole(value: string | null | undefined): Role | null {
  return ROLES.find((r) => r === value) ?? null;
}

/** Eine Rolle allein steht fuer ihre Vorlage. Nur der Inhaber ist von den gespeicherten Rechten unabhaengig. */
export function toGrant(who: Role | Grant): Grant {
  return typeof who === "string" ? { role: who, rights: ROLE_RIGHTS[who] } : who;
}

export function allows(who: Role | Grant, need: Need): boolean {
  if (need.access === "public" || need.access === "self") return true;
  const { role, rights } = toGrant(who);
  if (role === "INHABER") return true;
  // Pruefzugang: Seiten und Downloads nur nach Positivliste, bearbeiten nie.
  if (role === "PRUEFUNG" && need.auditor !== undefined) return need.auditor;
  if (need.access === "owner") return false;
  return hasScope(rights, need.scope, need.access === "read" ? "READ" : "WRITE");
}

/** Darf das Konto im Bereich etwas ansehen? */
export const canRead = (who: Role | Grant, ...scope: Scope): boolean => allows(who, { access: "read", scope });

/** Darf das Konto etwas aendern? Ohne Angabe: in irgendeinem Bereich. */
export const canWrite = (who: Role | Grant, ...scope: Scope): boolean => allows(who, { access: "work", scope: scope.length > 0 ? scope : ANY_AREA });
