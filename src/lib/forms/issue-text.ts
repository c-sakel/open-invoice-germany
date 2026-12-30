import { MISSING_TEXT, zodTextDe, type IssueShape } from "@/lib/i18n/zod-de";
import { fieldLabel } from "./field-labels";

export interface IssueLike extends IssueShape {
  path: readonly PropertyKey[];
  message: string;
}

/** Eigene Meldung, die ohne Feldnamen verstaendlich ist: ganzer Satz ("Bitte ... angeben.") oder mit Feld davor ("Betrag: ..."). */
const COMPLETE = /\.$|^[A-ZÄÖÜ][^:]*: /;

/**
 * Lesbarer Text eines Zod-Befunds fuer die Oberflaeche: deutscher Feldname statt Codename.
 * Meldungen, die ohne ihn verstaendlich sind oder das Feld schon nennen, bleiben unveraendert.
 */
export function issueText(issue: IssueLike): string {
  const { message } = issue;
  const standard = message === MISSING_TEXT || message === zodTextDe(issue);
  // Eigene Meldungen zur Liste als Ganzes ("Mindestens 2 Zeilen") nennen selbst, was fehlt.
  const wholeList = issue.path.length === 1 && issue.path[0] === "lines";
  if (!standard && (wholeList || COMPLETE.test(message))) return message;
  const label = fieldLabel(issue.path);
  if (label) return message.toLowerCase().includes(label.toLowerCase()) ? message : `${label}: ${message}`;
  // Ohne Feldnamen waere ein Standardtext wie "Angabe fehlt" allein unklar.
  return standard && !message.startsWith("Ungültige") ? `Ungültige Eingabe: ${message}` : message;
}

/** Erste Meldung eines `ZodError` fuer Server-Aktionen. */
export function firstError(issues: readonly IssueLike[]): string {
  const first = issues[0];
  return first ? issueText(first) : "Ungültige Eingabe.";
}
