import { z } from "zod";
import { listSearchSchema } from "@/schemas/list-search";

/** Suchparameter der Produktliste (`/produkte`). */
export const productListPageSchema = z.object({
  q: listSearchSchema,
  offset: z.coerce.number().int().min(0).default(0),
  archiviert: z.enum(["1"]).optional(),
  /** "gefuehrt": nur Artikel mit Bestandsfuehrung; "niedrig": davon die am Mindestbestand oder leeren. */
  bestand: z.enum(["gefuehrt", "niedrig"]).optional(),
});
