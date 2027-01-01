import type { CostCenterOption } from "@/domain/cost-center/manage";
import { inputCls } from "@/components/forms/fields";
import { optionText } from "./cost-center-ui";

/** Auswahl einer Kostenstelle; leerer Wert = ohne. */
export function CostCenterSelect({ id, value, onChange, options, disabled }: { id?: string; value: string; onChange: (id: string) => void; options: readonly CostCenterOption[]; disabled?: boolean }) {
  return (
    <select id={id} className={`${inputCls} w-full`} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      <option value="">Keine</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {optionText(o)}
        </option>
      ))}
    </select>
  );
}
