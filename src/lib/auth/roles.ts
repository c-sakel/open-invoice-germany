/**
 * Rollen und Zugriffsstufen. Reine Daten ohne Datenbank und ohne Next.js, damit Oberflaeche, Proxy und Tests dieselbe
 * Quelle nutzen. Jede Seite, Route und Server-Aktion hat genau eine Stufe (access-routes.ts, access-actions.ts).
 */
export const ROLES = ["INHABER", "MITARBEIT", "STEUERBUERO"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  INHABER: "Inhaber",
  MITARBEIT: "Mitarbeit",
  STEUERBUERO: "Steuerbüro",
};

export const ROLE_HINTS: Record<Role, string> = {
  INHABER: "Darf alles, auch Benutzer, Zugangsdaten und Einstellungen ändern.",
  MITARBEIT: "Schreibt Rechnungen, erfasst Belege, Kunden und Zahlungen. Keine wichtigen Einstellungen.",
  STEUERBUERO: "Darf nur ansehen und herunterladen. Kann nichts ändern und nichts verschicken.",
};

/**
 * public: ohne Anmeldung; self: jedes angemeldete Konto (nur eigene Kontodaten); read: ansehen und herunterladen;
 * work: taegliche Arbeit; owner: nur Inhaber. Was keine Stufe hat, gilt als `owner`.
 */
export type Access = "public" | "self" | "read" | "work" | "owner";

const GRANTS: Record<Role, ReadonlySet<Access>> = {
  INHABER: new Set(["public", "self", "read", "work", "owner"]),
  MITARBEIT: new Set(["public", "self", "read", "work"]),
  STEUERBUERO: new Set(["public", "self", "read"]),
};

/** Unbekannter Text aus der Datenbank ist keine Rolle (und hat damit keine Rechte). */
export function parseRole(value: string | null | undefined): Role | null {
  return ROLES.find((r) => r === value) ?? null;
}

export function allows(role: Role, access: Access): boolean {
  return GRANTS[role].has(access);
}

/** Darf die Rolle im Alltag etwas aendern (Rechnungen, Belege, Kunden, Zahlungen)? */
export function canWrite(role: Role): boolean {
  return allows(role, "work");
}
