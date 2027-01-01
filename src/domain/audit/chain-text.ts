/** Befunde der Protokollpruefung in einfachen Worten. Ohne Datenbankzugriff, auch fuer die Oberflaeche. */
export const CHAIN_REASONS = ["JOURNAL_MISMATCH", "DATABASE_OLDER", "ANCHOR_MISMATCH"] as const;
export type ChainReason = (typeof CHAIN_REASONS)[number];

/** Befunde, die nach einer gewollten Ruecksicherung entstehen und die der Inhaber bestaetigen kann. */
export function isConfirmableReason(reason: string | null | undefined): boolean {
  return reason === "DATABASE_OLDER" || reason === "ANCHOR_MISMATCH";
}

export const RESTORE_REASON_MIN = 10;
export const RESTORE_REASON_MAX = 500;

const dateTime = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const when = (d: Date): string => `${dateTime.format(d)} Uhr`;
const count = (n: number): string => `${n.toLocaleString("de-DE")} ${n === 1 ? "Eintrag" : "Einträge"}`;

export interface ChainFinding {
  valid: boolean;
  entries: number;
  reason: ChainReason | null;
  brokenEntryId: number | null;
  journalEntryId: string | null;
  anchor: { at: Date; entries: number } | null;
  matchingAnchorAt: Date | null;
}

const ASK = "Hast du selbst eine Sicherung zurückgespielt, bestätige das mit einer Begründung. Wenn nicht, lass prüfen, wer Zugriff auf die Datenbank hatte.";

export function chainFindingText(f: ChainFinding): string | null {
  if (f.valid) return null;
  const common = f.matchingAnchorAt ? ` Bis zum Prüfstand vom ${when(f.matchingAnchorAt)} stimmt alles überein.` : "";
  if (f.reason === "DATABASE_OLDER" && f.anchor) {
    return `Die Datenbank ist älter als der letzte Prüfstand im Belegarchiv vom ${when(f.anchor.at)}: dort ${count(f.anchor.entries)}, jetzt ${count(f.entries)}. Vermutlich wurde eine Sicherung zurückgespielt.${common} ${ASK}`;
  }
  if (f.reason === "ANCHOR_MISMATCH" && f.anchor) {
    return `Das Änderungsprotokoll hat einen anderen Inhalt als beim Prüfstand im Belegarchiv vom ${when(f.anchor.at)}. Das passiert, wenn nach einer zurückgespielten Sicherung weitergearbeitet wurde, oder wenn jemand die Datenbank ausgetauscht hat.${common} ${ASK}`;
  }
  if (f.reason === "JOURNAL_MISMATCH") return "Eine Buchung im Journal passt nicht zum Änderungsprotokoll. Lass das prüfen und hole den letzten guten Stand aus der Sicherung.";
  return `Das Änderungsprotokoll wurde verändert${f.brokenEntryId !== null ? ` (ab Eintrag ${f.brokenEntryId})` : ""}. Lass das prüfen und hole den letzten guten Stand aus der Sicherung.`;
}
