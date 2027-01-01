/**
 * Portal-Links gehoeren nie in Protokolle: Das Token in der URL ist das Zugangsgeheimnis des Kunden.
 * Protokolltexte (EmailLog, ChangeLog) enthalten statt der URL den Platzhalter "[Portal-Link]"; die
 * versendete Mail traegt den echten Link.
 */
export const PORTAL_LINK_MARKER = "[Portal-Link]";

/** Token = 32 Byte base64url ohne Padding (siehe portalTokenSchema). */
export const PORTAL_TOKEN_LENGTH = Math.ceil((32 * 8) / 6);

const PORTAL_URL = new RegExp(`(?:https?:\\/\\/[^\\s"'<>]*?)?\\/portal\\/[A-Za-z0-9_-]{${PORTAL_TOKEN_LENGTH}}(?![A-Za-z0-9_-])`, "g");

/** Bezahllinks (/zahlen/<token>) sind ebenso Zugangsgeheimnisse und werden genauso maskiert. */
export const PAY_LINK_MARKER = "[Zahlungslink]";
const PAY_URL = new RegExp(`(?:https?:\\/\\/[^\\s"'<>]*?)?\\/zahlen\\/[A-Za-z0-9_-]{${PORTAL_TOKEN_LENGTH}}(?![A-Za-z0-9_-])`, "g");

/** Angebotslinks (/angebot/<token>): wer den Link kennt, kann das Angebot annehmen. */
export const OFFER_LINK_MARKER = "[Angebotslink]";
const OFFER_URL = new RegExp(`(?:https?:\\/\\/[^\\s"'<>]*?)?\\/angebot\\/[A-Za-z0-9_-]{${PORTAL_TOKEN_LENGTH}}(?![A-Za-z0-9_-])`, "g");

/** Ersetzt jede Portal-, Bezahl- und Angebots-URL (mit oder ohne Basis) im Text durch den jeweiligen Platzhalter. */
export function maskPortalLinks(text: string): string {
  return text.replace(PORTAL_URL, PORTAL_LINK_MARKER).replace(PAY_URL, PAY_LINK_MARKER).replace(OFFER_URL, OFFER_LINK_MARKER);
}

/** Setzt Bezahl- und Angebotslink beim Wiederversand wieder ein; ohne gueltigen Link entfaellt die Zeile mit dem Platzhalter. */
export function restoreOrDropLink(text: string, marker: string, url: string | null | undefined): string {
  if (!text.includes(marker)) return text;
  if (url) return text.split(marker).join(url);
  return text.split("\n").filter((l) => !l.includes(marker)).join("\n");
}

/** Setzt den Platzhalter wieder gegen eine URL ein (Wiederversand); ohne URL bleibt der Text unveraendert. */
export function restorePortalLinks(text: string, url: string | null): string {
  if (!url || !text.includes(PORTAL_LINK_MARKER)) return text;
  return text.split(PORTAL_LINK_MARKER).join(url);
}
