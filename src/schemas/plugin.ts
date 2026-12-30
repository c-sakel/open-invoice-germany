import { z } from "zod";

/** Rohwerte der Einstellungsmaske; Felder und Formate prueft die Domain gegen die Felddefinition des Plugins. */
export const pluginSettingsInputSchema = z
  .object({
    values: z.record(z.string().max(100), z.string().max(2000)),
    fetchSince: z.iso.date().nullable(),
  })
  .strict();

export const pluginIdSchema = z.string().regex(/^[a-z0-9-]{1,60}$/);
