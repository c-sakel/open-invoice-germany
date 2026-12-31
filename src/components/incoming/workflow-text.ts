/** Texte der Oberflaeche zu den Fehlern der Belegbearbeitung (Server-Actions). */
import { INCOMING_BOOKED_TEXT, type IncomingWorkflowCode } from "@/domain/incoming/errors";

export const WORKFLOW_TEXT: Record<IncomingWorkflowCode, string> = {
  INVALID_TRANSITION: "Diese Aktion ist im aktuellen Status nicht möglich.",
  REASON_REQUIRED: "Bitte einen Grund angeben (3 bis 500 Zeichen).",
  PAID_DATE_INVALID: "Das Zahldatum ist ungültig oder liegt in der Zukunft.",
  NOTE_TOO_LONG: "Der Vermerk ist zu lang (höchstens 500 Zeichen).",
  STATUS_CONFLICT: "Die Rechnung wurde zwischenzeitlich geändert. Bitte die Seite neu laden.",
  STATUS_LOCKED: "Das ist in diesem Status gesperrt. Zuerst zurücksetzen.",
  MANUAL_NOT_ALLOWED: "Die Datei enthält bereits Kopfdaten; sie können nicht von Hand erfasst werden.",
  CONTACT_NOT_FOUND: "Kontakt nicht gefunden.",
  ALREADY_ASSIGNED: "Die Rechnung ist bereits einem Kontakt zugeordnet.",
  CONTACT_INCOMPLETE: "Für den Kontakt fehlen Angaben.",
  DOC_TYPE_FROM_FILE: "Bei einer E-Rechnung folgt der Belegtyp aus der Datei.",
  NUMBER_REQUIRED: "Bei Gutschriften und Rechnungen über 250 € ist die Belegnummer Pflicht.",
  MANUAL_SUM_MISMATCH: "Netto, Steuer und Brutto gehen nicht auf.",
  EXTRACTION_NOT_FOUND: "Das Ausleseergebnis gehört nicht zu dieser Rechnung.",
  INCOMING_BOOKED: INCOMING_BOOKED_TEXT,
};
