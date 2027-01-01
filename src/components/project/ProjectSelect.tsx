import { inputCls } from "@/components/forms/fields";
import type { ProjectOption } from "@/domain/project/label";
import { projectOptionText } from "./project-ui";

/** Auswahl eines Projekts; leerer Wert = ohne. */
export function ProjectSelect({ id, value, onChange, options, disabled, emptyLabel = "Keins" }: { id?: string; value: string; onChange: (id: string) => void; options: readonly ProjectOption[]; disabled?: boolean; emptyLabel?: string }) {
  return (
    <select id={id} className={`${inputCls} w-full min-w-0`} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {projectOptionText(o)}
        </option>
      ))}
    </select>
  );
}
