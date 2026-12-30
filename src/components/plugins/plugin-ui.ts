/** Feste Texte der Plugin-Oberfläche; Antworten des Anbieters erscheinen nie. */
import type { PluginErrorCode } from "@/lib/plugin/types";

export const GENERIC_PLUGIN_ERROR = "Die Aktion konnte nicht ausgeführt werden.";

const TEXTS: Record<PluginErrorCode, string> = {
  NOT_CONFIGURED: "Bitte zuerst die Zugangsdaten eintragen und speichern.",
  NOT_CONNECTED: "Bitte zuerst mit dem Konto verbinden.",
  BASE_URL_MISSING: "Dafür muss APP_BASE_URL auf die öffentliche https-Adresse dieser Instanz gesetzt sein.",
  STATE_INVALID: "Der Anmeldevorgang ist abgelaufen oder wurde schon verwendet. Bitte erneut verbinden.",
  AUTH_EXPIRED: "Die Anmeldung ist abgelaufen. Bitte erneut verbinden.",
  AUTH_REJECTED: "Der Anbieter hat die Anmeldung abgelehnt. Bitte Zugangsdaten und Redirect-Adresse prüfen.",
  SCOPE_MISSING: "Dem Konto fehlt die nötige Berechtigung. Bitte Berechtigung prüfen und erneut verbinden.",
  NOT_REGISTERED: "Die Anwendung ist beim Anbieter noch nicht registriert.",
  WRONG_REGION: "Das Konto gehört zu einer anderen Region. Bitte die Region ändern und erneut verbinden.",
  RATE_LIMITED: "Der Anbieter nimmt gerade keine weiteren Anfragen an. Der nächste Lauf versucht es erneut.",
  PROVIDER_ERROR: "Der Anbieter hat einen Fehler gemeldet.",
  UNEXPECTED_RESPONSE: "Die Antwort des Anbieters hat ein unbekanntes Format.",
  NOT_A_PDF: "Der Anbieter hat keine PDF-Datei geliefert.",
  TOO_LARGE: "Die Antwort des Anbieters ist zu groß.",
  NETWORK_FAILED: "Der Anbieter ist nicht erreichbar.",
  NETWORK_BLOCKED: "Verbindungen zu Anbietern sind auf dieser Instanz gesperrt (PLUGIN_NETWORK).",
  SECRET_UNREADABLE: "Die gespeicherten Zugangsdaten sind nicht lesbar. Bitte neu eingeben und erneut verbinden.",
  CONFLICT: "Die Einstellungen wurden gerade geändert. Bitte erneut versuchen.",
  DISABLED: "Der Abruf ist ausgeschaltet.",
  BUSY: "Die Belegannahme ist gerade ausgelastet. Der nächste Lauf macht weiter.",
  FILE_REJECTED: "Die Datei wurde nicht angenommen.",
  FETCH_SINCE_INVALID: "Der Abrufbeginn darf nicht in der Zukunft und höchstens drei Jahre zurück liegen.",
  MAIL_NOT_CONFIGURED: "Bitte zuerst unter Einstellungen → E-Mail den Mailversand einrichten.",
  MAIL_NOT_SENT: "Der Mailserver hat die E-Mail nicht angenommen.",
  MAIL_UNCLEAR: "Der Ausgang ist unklar. Bitte in DATEV nachsehen und den Beleg bei Bedarf selbst hochladen.",
  FORMAT_NOT_ACCEPTED: "Dieses Format nimmt der Empfänger per E-Mail nicht an. Bitte dort selbst hochladen.",
  FILE_UNREADABLE: "Die Datei konnte nicht gelesen werden.",
  KEY_MISSING: "Bitte zuerst einen Schlüssel erzeugen.",
  TOKEN_REJECTED: "Der Anbieter hat das API-Token abgelehnt. Bitte prüfen, ob es gültig ist, die nötige Berechtigung hat und zu diesem Konto gehört.",
  ACCOUNT_UNCLEAR: "Das Konto ließ sich nicht eindeutig bestimmen. Bitte die Konto-ID eintragen oder prüfen.",
  NO_DOCUMENT: "Der Anbieter führt zu diesem Eintrag (noch) keine PDF. Folgt eine, erscheint sie als eigener Eintrag.",
  DOCUMENT_UNAVAILABLE: "Der Anbieter gibt diese PDF über die Schnittstelle nicht heraus. Bitte dort selbst herunterladen und unter Belege hochladen.",
};

export function pluginErrorText(code: string | null): string {
  return code !== null && Object.hasOwn(TEXTS, code) ? TEXTS[code as PluginErrorCode] : GENERIC_PLUGIN_ERROR;
}

const DOCUMENT_STATUS: Record<string, string> = { RECEIVED: "Übernommen", DUPLICATE: "Schon vorhanden", FAILED: "Fehlgeschlagen", SENDING: "Wird gesendet", SENT: "Weitergeleitet", SKIPPED: "Nicht weitergeleitet", UNCLEAR: "Unklar" };
export function documentStatusLabel(status: string): string {
  return DOCUMENT_STATUS[status] ?? status;
}

export function runResultText(kind: "SOURCE" | "TARGET", r: { received: number; duplicates: number; failed: number; more: boolean }): string {
  const source = kind === "SOURCE";
  const parts = [`${r.received} ${source ? "neue Beleg(e)" : "Beleg(e) gesendet"}`];
  if (r.duplicates > 0) parts.push(`${r.duplicates} schon vorhanden`);
  if (r.failed > 0) parts.push(`${r.failed} ${source ? "fehlgeschlagen" : "nicht weitergeleitet"}`);
  return `${source ? "Abruf" : "Weiterleitung"} abgeschlossen: ${parts.join(", ")}.${r.more ? " Es stehen weitere Belege aus, der nächste Lauf macht weiter." : ""}`;
}
