import { z } from "zod";
import { isIsoDay } from "@/lib/iso-day";

/** Ueberweisungen je Datei. */
export const MAX_TRANSFERS = 100;

export const prepareTransferSchema = z
  .object({
    /** Zufallswert je geoeffneter Seite: doppeltes Absenden ergibt denselben Sammler. */
    requestKey: z.uuid(),
    executionDay: z.string().refine(isIsoDay, "Bitte ein gültiges Datum eingeben."),
    /** Angezeigte Summe; weicht sie ab, haben sich Belege inzwischen geaendert. */
    expectedTotalCents: z.number().int().positive(),
    items: z
      .array(z.object({ incomingInvoiceId: z.string().min(1).max(64), skonto: z.boolean(), ibanConfirmed: z.boolean() }).strict())
      .min(1, "Bitte mindestens einen Beleg auswählen.")
      .max(MAX_TRANSFERS, `Höchstens ${MAX_TRANSFERS} Belege je Datei.`),
  })
  .strict();
export type PrepareTransferInput = z.input<typeof prepareTransferSchema>;

/** Skontofrist eines Belegs, bezogen auf den offenen Betrag. */
export interface SkontoStep {
  until: string;
  discountCents: number;
}

/** Hoechster Abzug, dessen Frist am Ausfuehrungstag noch laeuft. */
export function skontoFor(steps: readonly SkontoStep[], executionDay: string): SkontoStep | null {
  return steps.filter((s) => s.until >= executionDay).reduce<SkontoStep | null>((best, s) => (best === null || s.discountCents > best.discountCents ? s : best), null);
}
