/** Zod-Schemas des DATEV-Stapels aus dem Journal (Oberfläche, REST und MCP teilen sie). */
import { z } from "zod";

export const datevMonthSchema = z.string().refine((s) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(s), "Monat im Format JJJJ-MM (Jahre 2000 bis 2099)");

export const journalBatchRequestSchema = z
  .object({
    month: datevMonthSchema.describe("Monat JJJJ-MM. Nachträge früher übergebener Monate kommen von selbst mit."),
    receiptLinks: z.boolean().optional().describe("Beleglink je Rechnung und Beleg setzen (Standard: ja). Die Kanzlei liest dazu das Belegpaket vor dem Stapel ein."),
    includeHandedOver: z.boolean().optional().describe("Nur wenn der Monat von Hand als übergeben markiert wurde: Die Kanzlei hat seine Buchungen noch nicht erhalten."),
    dryRun: z.boolean().optional().describe("true: nur Vorschau, es wird nichts geschrieben."),
  })
  .strict();
export type JournalBatchRequest = z.infer<typeof journalBatchRequestSchema>;

export const journalBatchSettingsSchema = z
  .object({
    creditorMode: z.enum(["COLLECTIVE", "PERSONAL"]).optional().describe("COLLECTIVE: alle Eingangsbelege auf den Sammelkreditor; PERSONAL: eine Nummer je Lieferant."),
    collectiveCreditorAccount: z.number("Sammelkreditor: ganze Zahl").int("Sammelkreditor: ganze Zahl").min(1).max(999_999_999).nullable().optional().describe("Sammelkreditor (Personenkonto ab 70000 bei vierstelligen Sachkonten)."),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Mindestens ein Feld angeben.");

export const creditorAccountSchema = z
  .object({ contactId: z.string().min(1).max(100), account: z.number("Kreditorennummer: ganze Zahl").int("Kreditorennummer: ganze Zahl").min(1).max(999_999_999).nullable() })
  .strict();

export const journalBatchStatusQuerySchema = z.object({ year: z.coerce.number().int().min(2000).max(2099) }).strict();
