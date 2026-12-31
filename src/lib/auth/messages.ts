/** Meldungen bei fehlenden Rechten. Ohne Server-Teile, damit auch die Oberflaeche sie wiedererkennt. */
export const FORBIDDEN_MESSAGE = "Dafür fehlt dir die Berechtigung. Frag den Inhaber, wenn du mehr Zugriff brauchst.";
export const TOTP_MESSAGE = "Bitte zuerst die Zwei-Faktor-Anmeldung einrichten (Einstellungen, Konto).";

/**
 * Hat der Server eine Aktion wegen fehlender Rechte abgelehnt? Dann die passende Meldung, sonst null (zum Beispiel bei
 * einem Verbindungsabbruch). Next.js wirft im Browser einen Fehler mit dem Text der Antwort; durchgereicht wird nur einer
 * unserer festen Texte, nie ein fremder.
 */
export function deniedText(e: unknown): string | null {
  const text = e instanceof Error ? e.message : null;
  return text === FORBIDDEN_MESSAGE || text === TOTP_MESSAGE ? text : null;
}
