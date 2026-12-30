import { z } from "zod";
import { listSearchSchema } from "@/schemas/list-search";

/** Suchparameter der Produktliste (`/produkte`). */
export const productListPageSchema = z.object({
  q: listSearchSchema,
  offset: z.coerce.number().int().min(0).default(0),
  archiviert: z.enum(["1"]).optional(),
});
