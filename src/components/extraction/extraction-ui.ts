/** Feste Texte der Einstellungsseite „Belege auslesen“ (rein, ohne Serverabhängigkeit; auch im Client nutzbar). */
import type { ExtractionErrorCode } from "@/domain/incoming/errors";

export const GENERIC_EXTRACTION_ERROR = "Die Aktion ist fehlgeschlagen. Bitte später erneut versuchen.";

const TEXT: Record<ExtractionErrorCode, string> = {
  NOT_ENABLED: "Bitte zuerst Endpunkt und Modell speichern und die Verbindung erfolgreich testen.",
  LIMIT_REACHED: "Das Tageslimit der KI-Auslesung ist erreicht.",
  E_INVOICE_AUTHORITATIVE: "Bei einer E-Rechnung gelten die Daten der Datei.",
  STATUS_LOCKED: "Der Beleg ist nicht mehr in Bearbeitung und wird nicht ausgelesen.",
  NO_CONTENT: "Der Beleg enthält nichts Auslesbares.",
  NETWORK_BLOCKED: "Die Verbindung zum Auslesedienst ist auf diesem Server nicht erlaubt.",
  HOST_NOT_ALLOWED:
    "Dieser Server ist nicht freigegeben. Der Betreiber der Installation muss ihn in EXTRACTION_HOSTS (öffentlich, https) oder EXTRACTION_LOCAL_HOSTS (lokal) eintragen.",
  TIMEOUT: "Der Auslesedienst hat nicht rechtzeitig geantwortet.",
  AUTH: "Der Auslesedienst hat den Zugang abgelehnt. Bitte den Schlüssel prüfen.",
  RATE_LIMITED: "Der Auslesedienst ist ausgelastet. Bitte später erneut versuchen.",
  SERVER: "Der Auslesedienst meldet einen Fehler.",
  INVALID_RESPONSE: "Die Antwort des Auslesedienstes ist nicht verwendbar. Bitte Endpunkt und Modell prüfen.",
  TOO_LARGE: "Der Beleg ist für die Auslesung zu groß.",
};

/** Gründe der Texterkennung auf dem eigenen Server; TIMEOUT und TOO_LARGE teilen sich beide Wege. */
const OCR_TEXT: Record<string, string> = {
  BROKEN: "Das Bild lässt sich nicht lesen. Bitte die Angaben eintippen oder den Beleg neu fotografieren.",
  TOO_LARGE: "Das Bild ist zu groß zum Lesen. Bitte kleiner aufnehmen oder die Angaben eintippen.",
  TIMEOUT: "Das Lesen hat zu lange gedauert. Bitte später erneut versuchen oder die Angaben eintippen.",
  MEMORY: "Das Bild braucht zum Lesen zu viel Speicher. Bitte die Angaben eintippen.",
  OCR_FAILED: "Der Text im Foto ließ sich nicht lesen. Bitte die Angaben eintippen.",
};

export function extractionErrorText(code: string | null, source?: string): string {
  if (code === null) return GENERIC_EXTRACTION_ERROR;
  if (source === "OCR" && OCR_TEXT[code]) return OCR_TEXT[code];
  return (TEXT as Record<string, string | undefined>)[code] ?? GENERIC_EXTRACTION_ERROR;
}

/** Erklärung für „eingeschaltet, aber Host nicht (mehr) freigegeben“. */
export const HOST_NOT_ALLOWED_NOTICE =
  "Die Auslesung ist eingeschaltet, aber der Server des Endpunkts ist nicht (mehr) freigegeben. Solange bleibt sie aus. Der Betreiber der Installation muss den Host in der Umgebungsvariable EXTRACTION_HOSTS (öffentliche Server, https) oder EXTRACTION_LOCAL_HOSTS (lokale Server) eintragen und die Anwendung neu starten.";

export const ENDPOINT_HINT =
  "Basisadresse des Dienstes im Chat-Completions-Format, z. B. https://dienst.example/v1 (ohne /chat/completions). Nur Server aus EXTRACTION_HOSTS (öffentlich, https) oder EXTRACTION_LOCAL_HOSTS (lokal) sind erlaubt.";

export function privacyText(host: string): string {
  return `Belege werden an ${host} übertragen; Auftragsverarbeitung mit dem Betreiber des Endpunkts ist geklärt.`;
}

export const PRIVACY_FALLBACK_HOST = "den eingetragenen Endpunkt";
