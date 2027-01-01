/** Kostenstellen: Eingaben. Nummer nur aus Zeichen, die DATEV in KOST1 annimmt (Buchstaben ohne Umlaute, Ziffern, Leerzeichen, Unterstrich). */
import { z } from "zod";

/** Laenge des Felds KOST1 im DATEV-Buchungsstapel. */
export const COST_CENTER_NUMBER_MAX = 36;
export const COST_CENTER_NAME_MAX = 60;

export const costCenterInputSchema = z
  .object({
    number: z
      .string("Nummer: ungültig.")
      .trim()
      .max(COST_CENTER_NUMBER_MAX, `Nummer: höchstens ${COST_CENTER_NUMBER_MAX} Zeichen.`)
      .regex(/^[A-Za-z0-9_ ]*$/, "Nummer: nur Buchstaben ohne Umlaute, Ziffern, Leerzeichen und Unterstrich.")
      .transform((v) => (v === "" ? null : v))
      .nullable()
      .default(null),
    name: z.string("Name fehlt.").trim().min(1, "Name fehlt.").max(COST_CENTER_NAME_MAX, `Name: höchstens ${COST_CENTER_NAME_MAX} Zeichen.`),
  })
  .strict();
export type CostCenterInput = z.input<typeof costCenterInputSchema>;

/** Filterwert der Listen für Belege ohne Kostenstelle. */
export const WITHOUT_COST_CENTER = "none";
export const costCenterFilterSchema = z.string().min(1).max(64).describe(`Id der Kostenstelle; "${WITHOUT_COST_CENTER}" = ohne Kostenstelle`);
/** Bedingung für Rechnung, Beleg und Einnahme. */
export const costCenterWhere = (v: string): { costCenterId: string | null } => ({ costCenterId: v === WITHOUT_COST_CENTER ? null : v });

/** Id einer Kostenstelle; `null` nimmt die Zuordnung weg. */
export const costCenterIdSchema = z.string("Kostenstelle: ungültig.").min(1, "Kostenstelle: ungültig.").max(64, "Kostenstelle: ungültig.").nullable();
