/** Angaben, wie sie die vorbelegte Maske ohne Zutun speichern wuerde: fuer Vorschlag, Bankzahlung und Belegliste schon vor dem Speichern. */
import type { MergedSuggestion } from "@/domain/incoming/extract/merge";
import { incomingManualSchema, type IncomingManual } from "@/schemas/incoming";
import { initialMask, maskToManual } from "./manual-mask";

/** Null, wenn Lieferant, Datum oder Betrag nicht erkannt wurden. */
export function assumedManual(merged: MergedSuggestion | null): { manual: IncomingManual; extractionId: string | null } | null {
  const initial = initialMask(null, merged, true);
  const r = maskToManual(initial.state);
  if (!r.ok) return null;
  const parsed = incomingManualSchema.safeParse(r.manual);
  return parsed.success ? { manual: parsed.data, extractionId: initial.extractionId } : null;
}
