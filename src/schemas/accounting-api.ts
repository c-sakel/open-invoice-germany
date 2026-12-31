/**
 * Eingaben der schreibenden Buchhaltungsschnittstellen (REST und MCP), soweit sie nicht schon in den Domaenen-Schemas
 * stehen: Id-Parameter, Periode lesen, Vorschau/Bestaetigung der IST-Gutschrift. Feste Meldungen, nie Eingabeinhalt.
 */
import { z } from "zod";
import { rateDecimalSchema } from "@/schemas";

const ID_MESSAGE = "Id: 1 bis 100 Zeichen";
export const accountingIdSchema = z.string(ID_MESSAGE).min(1, ID_MESSAGE).max(100, ID_MESSAGE);

const YEAR_MESSAGE = "Jahr: ganze Zahl von 2000 bis 2999";
export const periodListQuerySchema = z.object({
  year: z.coerce.number(YEAR_MESSAGE).int(YEAR_MESSAGE).min(2000, YEAR_MESSAGE).max(2999, YEAR_MESSAGE),
});
export type PeriodListQuery = z.infer<typeof periodListQuerySchema>;

export const istCreditConfirmSchema = z.object({
  digest: z.string("Prüfsumme: 64 Hexzeichen").regex(/^[0-9a-f]{64}$/, "Prüfsumme: 64 Hexzeichen").optional(),
});
export type IstCreditConfirmInput = z.infer<typeof istCreditConfirmSchema>;

/** Kurs eines Belegs in Fremdwährung als Dezimaltext („1.0840“), REST und MCP. */
const RATE_HELP = "Fremdwährung je Euro als Dezimaltext, z. B. 1.0840; weglassen = vorgeschlagener Kurs, null = Kurs entfernen.";
export const incomingFxRateInputSchema = z.object({ rate: rateDecimalSchema.nullable().optional().describe(RATE_HELP) });
/** Für MCP ohne Umwandlung: `saveFxRate` prüft und wandelt den Text um. */
export const incomingFxRateTextShape = { rate: z.string().max(20).nullable().optional().describe(RATE_HELP) };
