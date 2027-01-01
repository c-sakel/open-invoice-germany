/** Filterfeld und Texte rund um Kostenstellen (rein). */
import type { FilterField } from "@/components/list/FilterBar";
import type { CostCenterOption } from "@/domain/cost-center/manage";
import { WITHOUT_COST_CENTER } from "@/schemas/cost-center";

export const optionText = (o: CostCenterOption): string => (o.archived ? `${o.label} (archiviert)` : o.label);

/** Filter einer Liste; ohne Kostenstellen kein Feld. */
export function costCenterField(name: string, options: readonly CostCenterOption[]): FilterField[] {
  if (options.length === 0) return [];
  return [{ type: "select", name, label: "Kostenstelle", options: [...options.map((o) => ({ value: o.id, label: optionText(o) })), { value: WITHOUT_COST_CENTER, label: "ohne Kostenstelle" }] }];
}
