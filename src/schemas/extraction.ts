/**
 * Schemas der Belegauslesung: Vorschlag (aus Text oder KI), Hinweiscodes, Eingaben und Einstellungen.
 * Ein Vorschlag ist nie eine Buchung; er fuellt nur die Erfassungsmaske vor.
 */
import { z } from "zod";
import { MAX_AI_DAILY_LIMIT, MAX_AMOUNT_CENTS } from "@/domain/incoming/limits";
import { incomingDocTypeSchema, isValidIsoDay } from "@/schemas/incoming";

const isoDay = z.string().refine(isValidIsoDay, "Datum als YYYY-MM-DD.");
const cents = z.number().int().min(0).max(MAX_AMOUNT_CENTS);

export const extractionTaxLineSchema = z
  .object({
    rateBasisPoints: z.number().int().min(0).max(10_000),
    netCents: cents,
    taxCents: cents,
  })
  .strict();

export const extractionSuggestionSchema = z
  .object({
    supplierName: z.string().max(1_000).nullable(),
    supplierVatId: z.string().max(100).nullable(),
    number: z.string().max(1_000).nullable(),
    issueDate: isoDay.nullable(),
    dueDate: isoDay.nullable(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable(),
    grossCents: cents.nullable(),
    netCents: cents.nullable(),
    taxCents: cents.nullable(),
    taxes: z.array(extractionTaxLineSchema).max(5),
    iban: z.string().max(100).nullable(),
    docType: incomingDocTypeSchema.nullable(),
  })
  .strict();
export type ExtractionSuggestion = z.infer<typeof extractionSuggestionSchema>;

export const extractionHintCodeSchema = z.enum([
  "SUM_MISMATCH",
  "RATE_UNKNOWN",
  "DATE_OUT_OF_RANGE",
  "DUE_BEFORE_ISSUE",
  "IBAN_INVALID",
  "IBAN_OWN",
  "VAT_OWN",
  "TEXT_TRUNCATED",
  "NO_TEXT",
  "OCR_CHECK",
  "OCR_UNAVAILABLE",
]);
export type ExtractionHintCode = z.infer<typeof extractionHintCodeSchema>;

/** LOCAL = Text aus dem PDF bzw. Texterkennung aus dem Foto auf diesem Server, AI = konfigurierter Auslesedienst. */
export const extractInputSchema = z.object({ mode: z.enum(["LOCAL", "AI"]) }).strict();
export type ExtractInput = z.infer<typeof extractInputSchema>;

export const extractionSettingsInputSchema = z
  .object({
    endpointUrl: z.string().url().max(300),
    model: z.string().trim().min(1).max(100),
    /** undefined = unveraendert, "" = entfernen. */
    apiKey: z.string().max(500).optional(),
    dailyLimit: z.number().int().min(1).max(MAX_AI_DAILY_LIMIT),
    maxPages: z.number().int().min(1).max(5),
    autoExtract: z.boolean(),
  })
  .strict();
export type ExtractionSettingsInput = z.infer<typeof extractionSettingsInputSchema>;

/** Einschalten nur mit ausdruecklicher Kenntnisnahme der Datenweitergabe. */
export const extractionEnableSchema = z.object({ privacyAccepted: z.literal(true) }).strict();
export type ExtractionEnableInput = z.infer<typeof extractionEnableSchema>;
