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

const MAX_TEXTS = 3;

/** Alle Befunde in einer Zeile ("PLZ: Angabe fehlt; Land: Genau 2 Zeichen"), ab dem vierten nur noch die Anzahl. */
export function issuesText(issues: readonly IssueLike[]): string {
  const texts = [...new Set(issues.map(issueText))];
  if (texts.length <= 1) return firstError(issues);
  const shown = texts.slice(0, MAX_TEXTS).map((t) => t.replace(/\.$/, "")).join("; ");
  const rest = texts.length - MAX_TEXTS;
  return rest > 0 ? `${shown}; und ${rest} weitere` : shown;
}

/** Fehlertext einer Antwort fuer Formulare mit Platz: je Befund eine Zeile, sonst der Text der Antwort. */
export function responseErrorText(body: { error?: string; issues?: readonly IssueLike[] }, fallback: string): string {
  return body.issues && body.issues.length > 0 ? [...new Set(body.issues.map(issueText))].join("\n") : (body.error ?? fallback);
}

/** Erste Meldung eines `ZodError` fuer Server-Aktionen. */
export function firstError(issues: readonly IssueLike[]): string {
  const first = issues[0];
  return first ? issueText(first) : "Ungültige Eingabe.";
}
