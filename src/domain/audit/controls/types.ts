/**
 * Kontrollen des internen Kontrollsystems (GoBD Rz. 100-102): gemeinsame Typen. Je Kontrolle ein Modul mit `ControlDef`,
 * alle in `registry.ts`. Ohne Datenbankzugriff, damit Oberflaechen die Typen nutzen duerfen.
 */
import type { TimelinessView } from "@/domain/accounting/timeliness";

/** OK = in Ordnung, HINT = bitte ansehen, ACTION = handeln, UNKNOWN = kann das Programm nicht pruefen. */
export type ControlState = "OK" | "HINT" | "ACTION" | "UNKNOWN";

export const CONTROL_GROUPS = {
  NUMMERN: "Rechnungen und Nummern",
  BELEGE: "Belege",
  GELD: "Bank und Kasse",
  BUECHER: "Buchhaltung",
  DATEN: "Schutz der Daten",
  ZUGANG: "Zugang",
  DOKU: "Dokumentation",
} as const;
export type ControlGroup = keyof typeof CONTROL_GROUPS;

export interface ControlResult {
  state: ControlState;
  /** Zahl der Punkte, um die es geht (0 = keine). */
  count: number;
  /** Ergebnis in einem Satz, mit Zahl. */
  text: string;
  /** Hoechstens `DETAIL_MAX` Beispiele; nie Namen von Personen, der Kontrollbericht bewahrt sie dauerhaft auf. */
  details?: ControlDetail[];
}

export interface ControlDetail {
  text: string;
  href?: string;
}

export const DETAIL_MAX = 8;

/** Stand des Datenbank-Schutzes. */
export interface DbGuardStatus {
  ok: boolean;
  expected: number;
  active: number;
  missing: string[];
}

/** Ergebnis der letzten Pruefung der Archivdateien. */
export interface ArchiveCheckStatus {
  checkedAt: Date | null;
  files: number;
  problems: number;
  complete: boolean;
}

/** Stand des zweiten Archivs (S3). */
export interface ExternalArchiveStatus {
  paused: boolean;
  lockMode: "COMPLIANCE" | "GOVERNANCE" | "NONE";
  stored: number;
  pending: number;
  failed: number;
  damaged: number;
  since: Date;
  lastSuccessAt: Date | null;
  /** Aelteste Datei, die noch auf ihre Kopie wartet. */
  oldestPendingAt: Date | null;
}

/** Stand der Verfahrensdokumentation. */
export interface ProcedureDocStatus {
  state: "none" | "draft" | "approved" | "outdated";
  version: number | null;
  approvedAt: Date | null;
  openAnswers: number;
  changes: string[];
}

/** Auskuenfte anderer Bereiche; `null` = gibt es (noch) nicht, die Kontrolle entfaellt dann. */
export interface ControlProviders {
  dbGuard: () => Promise<DbGuardStatus | null>;
  archiveCheck: (orgId: string) => Promise<ArchiveCheckStatus | null>;
  procedureDoc: (orgId: string) => Promise<ProcedureDocStatus | null>;
  externalArchive: (orgId: string) => Promise<ExternalArchiveStatus | null>;
}

export interface ControlContext {
  orgId: string;
  now: Date;
  /** Buchhaltung eingeschaltet und eingerichtet; `start` = Buchfuehrungsbeginn. */
  accounting: { on: boolean; start: Date | null };
  providers: ControlProviders;
  /** Zeitnaehe-Auswertung, einmal je Lauf. */
  timeliness: () => Promise<TimelinessView>;
}

export interface ControlDef {
  key: string;
  group: ControlGroup;
  /** Was geprueft wird, in Alltagssprache. */
  title: string;
  why: string;
  /** Fundstelle, z. B. "GoBD Rz. 47, 50". */
  rz: string;
  href: string;
  /** Beschriftung des Links, solange etwas zu tun ist (sonst "Ansehen"). */
  action: string;
  /** Hat schon eine eigene Meldung (Sicherung, Kette, Speicherplatz): keine zweite aus den Kontrollen. */
  ownAlarm?: true;
  /** Steht auf der Startseite schon als eigener Punkt. */
  onStartPage?: true;
  /** null = betrifft diese Firma nicht, die Kontrolle erscheint nicht. */
  run: (ctx: ControlContext) => Promise<ControlResult | null>;
}

/** Eine Zeile der Uebersicht: Beschreibung und Ergebnis ohne Funktion. */
export interface ControlRow extends ControlResult {
  key: string;
  group: ControlGroup;
  title: string;
  why: string;
  rz: string;
  href: string;
  action: string;
}

export interface ControlOverview {
  checkedAt: Date;
  rows: ControlRow[];
  action: number;
  hint: number;
  unknown: number;
}
