/** Sperrfristen im zweiten Archiv: § 147 AO je Unterlagenart, ab Ende des Jahres, in dem die Unterlage entstand. Rein, ohne Datenbank. */
import { berlinMidnight, berlinYear } from "@/lib/berlin-time";
import { RETENTION_KINDS, type RetentionKind } from "@/domain/audit/retention";
import type { CopySource } from "./types";

const KIND: Readonly<Record<CopySource, RetentionKind>> = {
  INVOICE: "INVOICES",
  INCOME: "INVOICES",
  INCOMING: "RECEIPTS",
  ATTACHMENT: "RECEIPTS",
  BANK: "BANK",
  DUNNING: "LETTERS",
  DATEV: "BOOKS",
  PROCEDURE_DOC: "BOOKS",
  CONTROL_REPORT: "BOOKS",
  ANCHOR: "BOOKS",
  CHANGE_LOG: "BOOKS",
  JOURNAL: "BOOKS",
  INDEX: "BOOKS",
};

export const lockYears = (source: CopySource): number => RETENTION_KINDS.find((k) => k.key === KIND[source])!.years;

/** Erster Augenblick nach dem Ende der Frist. */
export const lockEnd = (year: number, years: number): Date => berlinMidnight(year + years + 1, 1, 1);

/** Ein angehaltenes Jahr (laufende Pruefung, Einspruch) bleibt mindestens bis zum Ende des naechsten Jahres gesperrt; die Sperre waechst mit. */
export const heldLockEnd = (now: Date): Date => lockEnd(berlinYear(now), 1);

export function plannedLockEnd(source: CopySource, year: number, held: ReadonlySet<number>, now: Date): Date {
  const end = lockEnd(year, lockYears(source));
  return held.has(year) && heldLockEnd(now) > end ? heldLockEnd(now) : end;
}
