/**
 * Grenzen fuer die Annahme von Eingangsrechnungen. Eine Stelle, damit alle Kanaele (Oberflaeche,
 * REST, MCP, Postfach) dieselben Werte nutzen.
 */
const MB = 1024 * 1024;

/** Groesse der angenommenen Datei (vor und nach dem Lesen). */
export const MAX_INCOMING_BYTES = 15 * MB;
/** Gesamtgroesse eines REST-Aufrufs (Base64 plus Rahmen). */
export const MAX_INCOMING_REST_BODY_BYTES = 21 * MB;
/** Dekodierte Dateigroesse beim MCP-Aufruf. */
export const MAX_INCOMING_MCP_BYTES = 2 * MB;
/** Dateien je Sammel-Upload. */
export const MAX_INCOMING_BATCH_FILES = 20;
/** Annahmen je Minute und Firma. */
export const INCOMING_RECEIVE_PER_MINUTE = 30;

/** PDF: Anlagen, dekomprimierte Groesse je Anlage und Laufzeit der Pruefung. */
export const MAX_PDF_ATTACHMENTS = 20;
export const MAX_PDF_ATTACHMENT_BYTES = 15 * MB;
export const PDF_EXTRACT_TIMEOUT_MS = 10_000;
/** PDF: Summe aller entpackten Bytes, geprueft Vorkommen von /EmbeddedFile und wartende Pruefungen. */
export const MAX_PDF_TOTAL_BYTES = 30 * MB;
export const MAX_PDF_CANDIDATES = 200;
export const MAX_PDF_QUEUE = 5;
/** Schematron-Pruefung: Laufzeit. */
export const VALIDATE_TIMEOUT_MS = 60_000;

/** Positionen, die je Beleg ausgelesen werden. */
export const MAX_INCOMING_LINES = 5_000;
/** Befunde je Pruefung und Zeichen je Befund. */
export const MAX_FINDINGS = 500;
export const MAX_FINDING_TEXT = 500;

/** Anzeigetexte und Notizen aus der Datei. */
export const MAX_DISPLAY_TEXT = 1_000;
export const MAX_NOTE_TEXT = 4_000;
/** Listen im Modell (Notizen, Anlagen, Steuerzeilen, Zahlungsarten, Vorrechnungen). */
export const MAX_LIST_ITEMS = 200;

/** Betraege aus fremden Dateien: groesster zulaessiger Betrag in Cent (Spaltenbreite Int32). */
export const MAX_AMOUNT_CENTS = 2_147_483_647;

/** Positionen je Antwort des MCP-Werkzeugs (die Antwort geht durch den Modellkontext). */
export const MAX_MCP_LINES = 200;
/** Manuelle Pruefungen je Minute und Firma (jede Pruefung startet einen eigenen Prozess). */
export const INCOMING_VALIDATE_PER_MINUTE = 10;

/** Hoechstens so viele Pruefungen duerfen laufen oder warten, damit eine manuelle Pruefung angenommen wird; sonst 503. */
export const MAX_MANUAL_VALIDATION_WAITING = 2;

/** Arbeitsablauf: Grund einer Ablehnung/Rueckstufung, Zahlungsvermerk, Empfaengername und Verwendungszweck (EPC). */
export const MIN_REASON_LENGTH = 3;
export const MAX_REASON_LENGTH = 500;
export const MAX_PAID_NOTE_LENGTH = 500;
export const MAX_EPC_NAME_LENGTH = 70;
export const MAX_EPC_REMITTANCE_LENGTH = 140;
/** Skonto: Stufen je Rechnung und groesste Frist in Tagen. */
export const MAX_SKONTO_TERMS = 3;
export const MAX_SKONTO_DAYS = 365;

/** Uebergabe an die Buchhaltung: Belege je ZIP, Summe der Originalgroessen, Aufrufe je Minute und Firma. */
export const MAX_HANDOVER_FILES = 2_000;
export const MAX_HANDOVER_BYTES = 500 * MB;
export const INCOMING_EXPORT_PER_MINUTE = 10;
/** Pruefer-Export: Eingangsrechnungen je Export. */
export const AUDIT_EXPORT_MAX_INCOMING = 20_000;
/** Pruefer-Export: Summe der Originalgroessen der Eingangsrechnungen und Aufrufe je Minute und Firma. */
export const AUDIT_EXPORT_MAX_INCOMING_BYTES = 2_048 * MB;
export const AUDIT_EXPORT_PER_MINUTE = 10;

/** Belegerfassung (Kamera/Scan): Seiten je Beleg, Bytes je Seite, groesste Kantenlaenge in Pixeln. */
export const MAX_CAPTURE_PAGES = 20;
export const MAX_CAPTURE_PAGE_BYTES = 4 * MB;
export const MAX_IMAGE_DIMENSION = 10_000;

/** Auslesen aus dem PDF-Text: Laufzeit, Heap des Workers, Seiten, Zeichen, Mindestlaenge, Bilder je PDF. */
export const PDF_TEXT_TIMEOUT_MS = 15_000;
export const PDF_TEXT_HEAP_MB = 256;
export const MAX_TEXT_PAGES = 5;
export const MAX_TEXT_CHARS = 20_000;
export const MIN_TEXT_CHARS = 40;
export const MAX_PDF_IMAGES = 5;
/**
 * Obergrenze aller entpackten Stream-Bytes (Flate) eines PDFs, geprueft VOR der Textextraktion im Worker:
 * resourceLimits begrenzen nur den V8-Heap, nicht ArrayBuffer-Speicher; eine PDF-Bombe wuerde sonst den Pod ausser Speicher bringen.
 */
export const PDF_TEXT_MAX_DECODED_BYTES = 64 * MB;
/** Zweite Verteidigungslinie: Wachstum des Prozess-RSS (MiB) waehrend der PDF-Textextraktion; RSS ist prozessweit, daher grosszuegig. */
export const PDF_TEXT_MAX_RSS_GROWTH_MB = 256;
/** Auslesungen je Minute und Firma. */
export const INCOMING_EXTRACT_PER_MINUTE = 10;

/** KI-Auslesung: Tageslimit (Standard, Hoechstwert), Seiten, Bildgroesse, Anfragegroesse, Laufzeit, Antwort, Inhaltszeichen. */
export const DEFAULT_AI_DAILY_LIMIT = 50;
export const MAX_AI_DAILY_LIMIT = 500;
export const MAX_AI_PAGES = 5;
export const MAX_AI_IMAGE_BYTES = 4 * MB;
export const MAX_AI_REQUEST_BYTES = 12 * MB;
export const AI_TIMEOUT_MS = 60_000;
export const MAX_AI_RESPONSE_BYTES = 256 * 1024;
export const MAX_AI_CONTENT_CHARS = 32_000;
/** Automatische Auslesung: Belege je Lauf; kleinste Bildgroesse eines Mail-Bildes (kleinere sind Dekoration). */
export const AUTO_EXTRACT_BATCH = 20;
export const MIN_MAIL_IMAGE_BYTES = 8 * 1024;
