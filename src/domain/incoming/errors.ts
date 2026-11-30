/**
 * Fehler der Eingangsrechnungs-Annahme. Meldungen enthalten nie Dateiinhalt.
 */
import { XmlSafetyError } from "@/lib/xml/safe";

export type IncomingFormatCode =
  | "EMPTY"
  | "TOO_LARGE"
  | "ZIP_NOT_SUPPORTED"
  | "UNSUPPORTED_TYPE"
  | "NOT_UTF8"
  | "UNSUPPORTED_ENCODING"
  | "FORBIDDEN_MARKUP"
  | "TOO_DEEP"
  | "TOO_MANY_ELEMENTS"
  | "MALFORMED"
  | "NOT_AN_INVOICE";

/** Die Datei kann nicht als Rechnung gelesen werden; 422. */
export class IncomingFormatError extends Error {
  readonly status = 422;
  constructor(
    message: string,
    readonly code: IncomingFormatCode,
  ) {
    super(message);
    this.name = "IncomingFormatError";
  }
}

/** Dieselbe Datei wurde bereits angenommen; 409 ALREADY_RECEIVED. */
export class IncomingDuplicateError extends Error {
  readonly status = 409;
  constructor(readonly existingId: string) {
    super("Diese Datei wurde bereits angenommen.");
    this.name = "IncomingDuplicateError";
  }
}

/** Die PDF-Pruefung ist ausgelastet; die Annahme wird nicht als "ohne Rechnungsdaten" abgelegt, sondern spaeter wiederholt (503). */
export class IncomingBusyError extends Error {
  readonly status = 503;
  constructor() {
    super("Die Annahme ist gerade ausgelastet. Bitte in einigen Sekunden erneut versuchen.");
    this.name = "IncomingBusyError";
  }
}

/** Uebersetzt Fehler der Sicherheitspruefung in Annahmefehler. */
export function toFormatError(e: unknown): unknown {
  if (!(e instanceof XmlSafetyError)) return e;
  if (e.code === "TOO_DEEP") return new IncomingFormatError("Die XML-Struktur ist zu tief verschachtelt.", "TOO_DEEP");
  if (e.code === "FORBIDDEN_MARKUP") {
    return new IncomingFormatError(
      `Die Datei enthaelt nicht erlaubtes Markup (${e.detail ?? "DTD/Entities"}).`,
      "FORBIDDEN_MARKUP",
    );
  }
  return new IncomingFormatError("Die Datei ist kein gueltiges XML.", "MALFORMED");
}

export type IncomingWorkflowCode =
  | "INVALID_TRANSITION"
  | "REASON_REQUIRED"
  | "PAID_DATE_INVALID"
  | "NOTE_TOO_LONG"
  | "STATUS_CONFLICT"
  | "STATUS_LOCKED"
  | "MANUAL_NOT_ALLOWED"
  | "CONTACT_NOT_FOUND"
  | "ALREADY_ASSIGNED"
  | "CONTACT_INCOMPLETE"
  | "DOC_TYPE_FROM_FILE"
  | "NUMBER_REQUIRED"
  | "MANUAL_SUM_MISMATCH"
  | "EXTRACTION_NOT_FOUND"
  | "INCOMING_BOOKED";

const WORKFLOW_STATUS: Record<IncomingWorkflowCode, number> = {
  INVALID_TRANSITION: 409,
  REASON_REQUIRED: 400,
  PAID_DATE_INVALID: 400,
  NOTE_TOO_LONG: 400,
  STATUS_CONFLICT: 409,
  STATUS_LOCKED: 409,
  MANUAL_NOT_ALLOWED: 422,
  CONTACT_NOT_FOUND: 422,
  ALREADY_ASSIGNED: 409,
  CONTACT_INCOMPLETE: 422,
  DOC_TYPE_FROM_FILE: 422,
  NUMBER_REQUIRED: 422,
  MANUAL_SUM_MISMATCH: 422,
  EXTRACTION_NOT_FOUND: 422,
  INCOMING_BOOKED: 409,
};

/** Fester Text: Kopfdaten, Zuordnung und Ablehnen sind bei gebuchtem Beleg gesperrt (erst Storno der Buchung). */
export const INCOMING_BOOKED_TEXT = "Die Eingangsrechnung ist gebucht. Änderungen erst nach dem Storno der Buchung.";

/** Fehler im Bearbeitungsablauf (Status, Zuordnung, Kopfdaten von Hand); `status` ist der HTTP-Status. */
export class IncomingWorkflowError extends Error {
  readonly status: number;
  constructor(
    message: string,
    readonly code: IncomingWorkflowCode,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "IncomingWorkflowError";
    this.status = WORKFLOW_STATUS[code];
  }
}

/** Das Ausleseprotokoll (`IncomingExtraction`) ist append-only; nur `create` ist erlaubt. */
export class IncomingExtractionImmutableError extends Error {
  constructor() {
    super("Ausleseprotokoll ist unveraenderlich.");
    this.name = "IncomingExtractionImmutableError";
  }
}

export type ExtractionErrorCode =
  | "NOT_ENABLED"
  | "LIMIT_REACHED"
  | "E_INVOICE_AUTHORITATIVE"
  | "STATUS_LOCKED"
  | "NO_CONTENT"
  | "NETWORK_BLOCKED"
  | "HOST_NOT_ALLOWED"
  | "TIMEOUT"
  | "AUTH"
  | "RATE_LIMITED"
  | "SERVER"
  | "INVALID_RESPONSE"
  | "TOO_LARGE";

const EXTRACTION_TEXT: Record<ExtractionErrorCode, string> = {
  NOT_ENABLED: "Die KI-Auslesung ist nicht eingeschaltet.",
  LIMIT_REACHED: "Das Tageslimit der KI-Auslesung ist erreicht.",
  E_INVOICE_AUTHORITATIVE: "Bei einer E-Rechnung gelten die Daten der Datei.",
  STATUS_LOCKED: "Der Beleg ist nicht mehr in Bearbeitung und wird nicht ausgelesen.",
  NO_CONTENT: "Der Beleg enthaelt nichts Auslesbares.",
  NETWORK_BLOCKED: "Die Verbindung zum Auslesedienst ist nicht erlaubt.",
  HOST_NOT_ALLOWED: "Der Server des Auslesedienstes ist nicht freigegeben.",
  TIMEOUT: "Der Auslesedienst hat nicht rechtzeitig geantwortet.",
  AUTH: "Der Auslesedienst hat den Zugang abgelehnt.",
  RATE_LIMITED: "Der Auslesedienst ist ausgelastet. Bitte spaeter erneut versuchen.",
  SERVER: "Der Auslesedienst meldet einen Fehler.",
  INVALID_RESPONSE: "Die Antwort des Auslesedienstes ist nicht verwendbar.",
  TOO_LARGE: "Der Beleg ist fuer die Auslesung zu gross.",
};

/** Fehler der Auslesung; Text fest, nie mit Eingabe- oder Antwortinhalt. */
export class ExtractionError extends Error {
  constructor(readonly code: ExtractionErrorCode) {
    super(EXTRACTION_TEXT[code]);
    this.name = "ExtractionError";
  }
}

export type CaptureErrorCode = "NOT_JPEG" | "TOO_MANY_PAGES" | "PAGE_TOO_LARGE" | "DIMENSION" | "UNSUPPORTED_COLOR";

const CAPTURE_TEXT: Record<CaptureErrorCode, string> = {
  NOT_JPEG: "Die Seite ist kein gueltiges JPEG-Bild.",
  TOO_MANY_PAGES: "Zu viele Seiten fuer einen Beleg.",
  PAGE_TOO_LARGE: "Eine Seite ist zu gross.",
  DIMENSION: "Die Bildabmessungen sind nicht zulaessig.",
  UNSUPPORTED_COLOR: "Der Farbraum des Bildes wird nicht unterstuetzt.",
};

/** Fehler der Seitenaufnahme (Kamera/Scan); Text fest, ohne Eingabeinhalt. */
export class CaptureError extends Error {
  constructor(readonly code: CaptureErrorCode) {
    super(CAPTURE_TEXT[code]);
    this.name = "CaptureError";
  }
}
