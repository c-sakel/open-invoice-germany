import { Chip } from "@/components/users/user-ui";

const WORDS: Record<number, string> = { 400: "Ungültige Angaben", 401: "Nicht angemeldet", 403: "Keine Berechtigung", 404: "Nicht gefunden", 409: "Geht gerade nicht", 413: "Zu groß", 422: "Nicht möglich", 429: "Zu viele Anfragen" };

/** Ergebnis einer Anfrage in Worten, der Status dahinter. */
export function StatusChip({ status }: { status: number }) {
  const word = status < 400 ? "In Ordnung" : (WORDS[status] ?? (status >= 500 ? "Serverfehler" : "Abgelehnt"));
  return <Chip tone={status < 400 ? "good" : status >= 500 ? "bad" : "warn"}>{`${word} (${status})`}</Chip>;
}
