/** Eingaben der Kontrollen (Einstellungen, Prüfung). */
import { z } from "zod";

const id = z.string().min(1).max(64);
const reason = z.string("Bitte gib einen Grund an.").trim().min(5, "Bitte beschreib den Grund in ein paar Worten.").max(500, "Höchstens 500 Zeichen.");

export const restoreTestSchema = z
  .object({
    testedOn: z.iso.date("Bitte gib den Tag der Probe an."),
    ok: z.boolean(),
    note: z.string().trim().max(500, "Höchstens 500 Zeichen.").optional(),
  })
  .strict();

/** Erklärung einer Lücke: genau der angezeigte Bereich eines Nummernkreises. */
export const gapExplanationSchema = z
  .object({ docType: z.string().min(1).max(40), seriesKey: z.string().min(1).max(200), from: z.number().int().min(0), to: z.number().int().min(0), reason })
  .strict();

export const reportAckSchema = z.object({ reportId: id, note: z.string().trim().max(500, "Höchstens 500 Zeichen.").optional() }).strict();

export const retentionHoldSchema = z.object({ year: z.number().int().min(1990).max(2200), active: z.boolean(), reason }).strict();

export const controlReportListSchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(12) }).strict();
