/** Gemeinsame Typen der Verfahrensdokumentation (rein, auch im Browser benutzbar). */

/** Ein Programmteil, eine Schnittstelle oder ein Dienst. Nicht genutzte stehen ausdruecklich als "wird nicht genutzt" im Dokument. */
export interface SystemFact {
  key: string;
  label: string;
  purpose: string;
  used: boolean;
  detail: string | null;
}

export interface ListFact {
  id: string;
  label: string;
  value: string;
}

/**
 * Was das Programm ueber den eigenen Einsatz weiss. Enthaelt nie Passwoerter, Schluessel, Tokens, Postfach- oder
 * Upload-Adressen, volle IBAN oder Kundendaten.
 */
export interface ProcedureFacts {
  company: { name: string; address: string; owner: string | null; taxNumber: string | null; vatId: string | null; taxScheme: string; smallBusiness: boolean };
  program: { version: string; commit: string | null };
  accounting: {
    setUp: boolean;
    enabled: boolean;
    chart: string | null;
    start: string | null;
    creditorMode: string;
    vatPeriod: string;
    permanentExtension: boolean;
    zmPeriod: string | null;
    oss: string | null;
    years: { year: number; taxation: string; complete: boolean }[];
  };
  systems: SystemFact[];
  /** Was ohne Zutun eines Menschen passiert. */
  automations: SystemFact[];
  users: ListFact[];
  bankAccounts: ListFact[];
  cashBooks: ListFact[];
  numberRanges: (ListFact & { example: string })[];
  dunningStages: ListFact[];
  storage: { database: string; archiveDir: string; attachmentsDir: string; /** Zweites Archiv in einem S3-Speicher, `null` = nicht eingerichtet. */ secondArchive: string | null };
  backup: { monitored: boolean; lastOkAt: string | null };
  chain: { checkedAt: string; valid: boolean } | null;
  schedulerOn: boolean;
}

/** Momentaufnahme je Fassung: nur, was eine neue Fassung ausloesen soll. */
export interface FactSnapshot {
  /** Haupt- und Nebenversion, z. B. "1.5": reine Fehlerbehebungen loesen nichts aus. */
  program: string;
  single: Record<string, { label: string; value: string }>;
  lists: Record<string, { label: string; items: Record<string, { label: string; value: string }> }>;
}

export type ProcedureDocState = "none" | "draft" | "approved" | "outdated";
