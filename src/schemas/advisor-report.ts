/** Zod-Schemas für den Versand der Auswertungen an die Steuerberatung (Einstellungen und Senden). */
import { z } from "zod";
import { SENDABLE_KINDS } from "@/domain/accounting/report/files/kinds";
import { RESULT_PERIOD_PATTERN } from "@/domain/accounting/report/bwa/period";

const email = z.string("E-Mail-Adresse fehlt").trim().min(1, "E-Mail-Adresse fehlt").max(254, "E-Mail-Adresse: höchstens 254 Zeichen").pipe(z.email("Das ist keine gültige E-Mail-Adresse"));
const kinds = z
  .array(z.enum(SENDABLE_KINDS, "Unbekannte Auswertung"))
  .min(1, "Wähle mindestens eine Auswertung")
  .max(SENDABLE_KINDS.length)
  .transform((list) => SENDABLE_KINDS.filter((k) => list.includes(k)));

export const advisorSettingsSchema = z.object({
  email,
  kinds,
  includeCsv: z.boolean(),
  autoEnabled: z.boolean().default(false),
  autoDay: z.number("Tag: ganze Zahl von 1 bis 28").int("Tag: ganze Zahl von 1 bis 28").min(1, "Tag: ganze Zahl von 1 bis 28").max(28, "Tag: ganze Zahl von 1 bis 28").default(10),
});
export type AdvisorSettingsInput = z.input<typeof advisorSettingsSchema>;

export const advisorSendSchema = z.object({
  kinds,
  year: z.number().int().min(2000).max(2999),
  period: z.string().regex(RESULT_PERIOD_PATTERN, "Zeitraum: Monat, Quartal oder Jahr"),
  includeCsv: z.boolean(),
  subject: z.string().trim().min(1, "Betreff fehlt").max(200, "Betreff: höchstens 200 Zeichen"),
  text: z.string().trim().min(1, "Text fehlt").max(5000, "Text: höchstens 5000 Zeichen"),
});
export type AdvisorSendInput = z.input<typeof advisorSendSchema>;
