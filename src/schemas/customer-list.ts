import { z } from "zod";
import { listSearchSchema } from "@/schemas/list-search";

/** Filter der Kontaktliste nach der aus Belegen abgeleiteten Rolle; ohne Angabe alle. */
export const contactRoleFilterSchema = z.enum(["kunden", "lieferanten"]);
export type ContactRoleFilter = z.infer<typeof contactRoleFilterSchema>;

/** Suchparameter der Kundenliste (`/kunden`). */
export const customerListPageSchema = z.object({
  q: listSearchSchema,
  offset: z.coerce.number().int().min(0).default(0),
  archiviert: z.enum(["1"]).optional(),
  rolle: contactRoleFilterSchema.optional(),
});
export type CustomerListPageInput = z.infer<typeof customerListPageSchema>;
