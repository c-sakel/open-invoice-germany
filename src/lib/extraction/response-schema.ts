/**
 * Antwortformat der KI-Auslesung: JSON-Schema fuer den Dienst (strikt) und Zod-Schema fuer die Pruefung
 * der Antwort. Betraege Integer-Cent, Datum ISO, Steuersaetze in Basispunkten; Zusatzschluessel sind ungueltig.
 */
import { DOC_TYPES } from "@/domain/incoming/doc-type";
import { MAX_AMOUNT_CENTS } from "@/domain/incoming/limits";
import { extractionSuggestionSchema } from "@/schemas/extraction";

/** Pruefschema der Antwort = Vorschlag (strict). */
export const aiResponseSchema = extractionSuggestionSchema;

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({ type: [type, "null"], ...extra });

export const BELEG_JSON_SCHEMA_NAME = "beleg_kopfdaten";

export const belegJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["supplierName", "supplierVatId", "number", "issueDate", "dueDate", "currency", "grossCents", "netCents", "taxCents", "taxes", "iban", "docType"],
  properties: {
    supplierName: nullable("string", { maxLength: 1000, description: "Name des Ausstellers" }),
    supplierVatId: nullable("string", { maxLength: 100, description: "USt-IdNr. des Ausstellers" }),
    number: nullable("string", { maxLength: 1000, description: "Beleg- oder Rechnungsnummer" }),
    issueDate: nullable("string", { description: "Belegdatum als YYYY-MM-DD" }),
    dueDate: nullable("string", { description: "Faelligkeit als YYYY-MM-DD" }),
    currency: nullable("string", { pattern: "^[A-Z]{3}$", description: "ISO-4217-Code" }),
    grossCents: nullable("integer", { minimum: 0, maximum: MAX_AMOUNT_CENTS, description: "Brutto in Cent" }),
    netCents: nullable("integer", { minimum: 0, maximum: MAX_AMOUNT_CENTS, description: "Netto in Cent" }),
    taxCents: nullable("integer", { minimum: 0, maximum: MAX_AMOUNT_CENTS, description: "Steuer in Cent" }),
    taxes: {
      type: "array",
      maxItems: 5,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["rateBasisPoints", "netCents", "taxCents"],
        properties: {
          rateBasisPoints: { type: "integer", minimum: 0, maximum: 10000, description: "Steuersatz in Basispunkten (19 % = 1900)" },
          netCents: { type: "integer", minimum: 0, maximum: MAX_AMOUNT_CENTS },
          taxCents: { type: "integer", minimum: 0, maximum: MAX_AMOUNT_CENTS },
        },
      },
    },
    iban: nullable("string", { maxLength: 100, description: "IBAN des Ausstellers" }),
    docType: { type: ["string", "null"], enum: [...DOC_TYPES, null] },
  },
} as const;
