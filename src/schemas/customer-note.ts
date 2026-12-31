import { z } from "zod";
import { dayKeySchema } from "./travel";

export const customerNoteSchema = z.object({
  day: dayKeySchema,
  text: z.string().trim().min(1, "Bitte eine Notiz eingeben.").max(2000, "Notiz: höchstens 2000 Zeichen"),
  /** Tag der Erinnerung; null = keine. */
  remindOn: dayKeySchema.nullable().default(null),
});
export type CustomerNoteInput = z.input<typeof customerNoteSchema>;
