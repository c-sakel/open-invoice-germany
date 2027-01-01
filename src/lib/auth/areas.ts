/**
 * Arbeitsbereiche und Stufen fuer die Rechte je Benutzer. Reine Daten wie roles.ts. Welche Seite, Route oder Aktion zu welchem
 * Bereich gehoert, steht in access-areas.ts; die Entscheidung faellt an einer Stelle (gate.ts).
 */
export const AREAS = ["RECHNUNGEN", "BELEGE", "BANK", "KUNDEN", "PROJEKTE", "STEUERN", "AUSWERTUNGEN", "EINSTELLUNGEN"] as const;
export type Area = (typeof AREAS)[number];

export const AREA_LABELS: Record<Area, string> = {
  RECHNUNGEN: "Rechnungen & Angebote",
  BELEGE: "Belege",
  BANK: "Bank & Zahlungen",
  KUNDEN: "Kunden & Produkte",
  PROJEKTE: "Projekte & Zeiten",
  STEUERN: "Steuern & Buchhaltung",
  AUSWERTUNGEN: "Auswertungen",
  EINSTELLUNGEN: "Einstellungen",
};

export const AREA_HINTS: Record<Area, string> = {
  RECHNUNGEN: "Rechnungen, Angebote, Lieferscheine, Mahnungen, andere Einnahmen",
  BELEGE: "Ausgaben, Postfach, regelmäßige Ausgaben, Fahrten",
  BANK: "Kontoumsätze, Überweisungen, Kasse, Geldvorschau",
  KUNDEN: "Kunden, Lieferanten, Produkte und Lager",
  PROJEKTE: "Projekte und erfasste Stunden",
  STEUERN: "Umsatzsteuer, Anlagen, Journal, DATEV",
  AUSWERTUNGEN: "Finanzübersicht, Umsätze, offene Posten, Planung",
  EINSTELLUNGEN: "Firmendaten mit Bankverbindung, Briefpapier, Mahnstufen. Benutzer, Zugangsdaten und API bleiben beim Inhaber.",
};

export const LEVELS = ["NONE", "READ", "WRITE"] as const;
export type Level = (typeof LEVELS)[number];

export const LEVEL_LABELS: Record<Level, string> = { NONE: "Kein Zugriff", READ: "Ansehen", WRITE: "Bearbeiten" };

export type AreaRights = Readonly<Record<Area, Level>>;

/** Dieselbe Stufe in allen Bereichen, einzelne davon abweichend. */
export function rightsOf(base: Level, other: Partial<Record<Area, Level>> = {}): AreaRights {
  return Object.fromEntries(AREAS.map((a) => [a, other[a] ?? base])) as Record<Area, Level>;
}

export const NO_RIGHTS: AreaRights = rightsOf("NONE");

/**
 * Bereiche, die eine Anfrage braucht: jeder Eintrag muss erfuellt sein, eine innere Liste heisst "einer davon genuegt".
 * `["PROJEKTE", "RECHNUNGEN"]` = beide, `[["KUNDEN", "RECHNUNGEN"]]` = einer von beiden.
 */
export type Scope = readonly (Area | readonly Area[])[];

/** Gemeinsame Seiten (Startseite, Suche, Aufgaben): irgendein Bereich genuegt. Den Inhalt filtert die Seite selbst nach Bereich. */
export const ANY_AREA: Scope = [AREAS];

const reaches = (have: Level, need: Level): boolean => LEVELS.indexOf(have) >= LEVELS.indexOf(need);

export function hasScope(rights: AreaRights, scope: Scope, need: "READ" | "WRITE"): boolean {
  return scope.length > 0 && scope.every((s) => (typeof s === "string" ? reaches(rights[s], need) : s.some((a) => reaches(rights[a], need))));
}

/** Gespeicherte Rechte lesen. Unbekannte Bereiche entfallen, fehlende und ungueltige Angaben heissen "kein Zugriff". */
export function parseRights(json: string | null | undefined): AreaRights {
  let raw: unknown = null;
  try {
    raw = JSON.parse(json ?? "null");
  } catch {
    return NO_RIGHTS;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return NO_RIGHTS;
  const given = raw as Record<string, unknown>;
  return Object.fromEntries(AREAS.map((a) => [a, LEVELS.find((l) => Object.hasOwn(given, a) && l === given[a]) ?? "NONE"])) as Record<Area, Level>;
}

export const sameRights = (a: AreaRights, b: AreaRights): boolean => AREAS.every((x) => a[x] === b[x]);
