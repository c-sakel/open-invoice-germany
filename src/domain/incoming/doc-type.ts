/**
 * Belegtyp einer Eingangsrechnung bzw. eines erfassten Belegs. Bei einer E-Rechnung bestimmt der
 * Dokumenttyp (BT-3) der Datei den Typ, sonst die Angabe beim Erfassen.
 */
import { CREDIT_TYPE_CODES } from "./payment-instruction";

export const DOC_TYPES = ["INVOICE", "RECEIPT", "CREDIT_NOTE", "OWN_RECEIPT", "OTHER"] as const;
export type DocType = (typeof DOC_TYPES)[number];

const LABELS: Record<DocType, string> = {
  INVOICE: "Rechnung",
  RECEIPT: "Quittung/Kassenbon",
  CREDIT_NOTE: "Gutschrift",
  OWN_RECEIPT: "Eigenbeleg",
  OTHER: "Sonstiger Beleg",
};

export function docTypeLabel(t: DocType): string {
  return LABELS[t];
}

/** Bezeichnung einer Datei ohne E-Rechnung (PDF/Bild) je Belegtyp: nur Rechnung/Gutschrift heissen "sonstige Rechnung". */
const OTHER_FILE_LABELS: Record<DocType, string> = {
  INVOICE: "sonstige Rechnung",
  CREDIT_NOTE: "sonstige Rechnung",
  RECEIPT: "Quittung/Kassenbon",
  OWN_RECEIPT: "Eigenbeleg",
  OTHER: "sonstiger Beleg",
};

export function otherFileLabel(t: DocType): string {
  return OTHER_FILE_LABELS[t];
}

/** Gutschrift-Codes (BT-3) ergeben CREDIT_NOTE, alles andere (auch fehlend) INVOICE. */
export function docTypeFromTypeCode(typeCode: string | null): DocType {
  return typeCode !== null && CREDIT_TYPE_CODES.has(typeCode) ? "CREDIT_NOTE" : "INVOICE";
}

/** Gespeicherte Zeichenkette als Belegtyp; Unbekanntes gilt als INVOICE. */
export function asDocType(v: string): DocType {
  return (DOC_TYPES as readonly string[]).includes(v) ? (v as DocType) : "INVOICE";
}
