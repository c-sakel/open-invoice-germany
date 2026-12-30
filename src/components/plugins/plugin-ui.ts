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
};

export function pluginErrorText(code: string | null): string {
  return code !== null && Object.hasOwn(TEXTS, code) ? TEXTS[code as PluginErrorCode] : GENERIC_PLUGIN_ERROR;
}

const DOCUMENT_STATUS: Record<string, string> = { RECEIVED: "Übernommen", DUPLICATE: "Schon vorhanden", FAILED: "Fehlgeschlagen" };
export function documentStatusLabel(status: string): string {
  return DOCUMENT_STATUS[status] ?? status;
}

export function runResultText(r: { received: number; duplicates: number; failed: number; more: boolean }): string {
  const parts = [`${r.received} neue Beleg(e)`];
  if (r.duplicates > 0) parts.push(`${r.duplicates} schon vorhanden`);
  if (r.failed > 0) parts.push(`${r.failed} fehlgeschlagen`);
  return `Abruf abgeschlossen: ${parts.join(", ")}.${r.more ? " Es stehen weitere Belege aus, der nächste Lauf macht weiter." : ""}`;
}
