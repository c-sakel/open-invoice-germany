"use client";

import { useFormStatus } from "react-dom";

export const inputCls =
  "rounded-md border border-rule-strong px-3.5 py-2.5 text-[15px] focus:border-pen disabled:bg-well";
/** Dichte Variante NUR fuer die Positionstabelle des Editors (Phase 13b): dort stehen bis zu
 *  acht Eingaben nebeneinander in einer `min-w-[880px]`-Tabelle — mit `inputCls` bricht die
 *  Zeile um bzw. erzwingt waagerechtes Scrollen. Bewusst dieselbe Rahmen-/Fokusdefinition,
 *  nur kleinere Innenabstaende und Schrift. */
export const inputDenseCls =
  "rounded-md border border-rule-strong px-2 py-1 text-sm focus:border-pen disabled:bg-well";

interface BaseField {
  label: string;
  name: string;
  defaultValue?: string | null;
  required?: boolean;
  placeholder?: string;
  hint?: string;
  className?: string;
}

export function TextField({
  label,
  name,
  defaultValue,
  required,
  placeholder,
  hint,
  className,
  type = "text",
  onChange,
  autoComplete,
  inputMode,
  maxLength,
  disabled,
}: BaseField & { type?: string; autoComplete?: string; inputMode?: "text" | "numeric"; maxLength?: number; disabled?: boolean; onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void }) {
  return (
    <label className={`flex flex-col gap-1 text-sm ${className ?? ""}`}>
      <span className="font-medium text-ink-soft">
        {label}
        {required && <span className="text-stamp"> *</span>}
      </span>
      <input
        className={inputCls}
        name={name}
        type={type}
        defaultValue={defaultValue ?? undefined}
        required={required}
        placeholder={placeholder}
        onChange={onChange}
        autoComplete={autoComplete}
        inputMode={inputMode}
        maxLength={maxLength}
        disabled={disabled}
      />
      {hint && <span className="text-xs text-ink-muted">{hint}</span>}
    </label>
  );
}

export function TextAreaField({ label, name, defaultValue, required, placeholder, hint, className }: BaseField) {
  return (
    <label className={`flex flex-col gap-1 text-sm ${className ?? ""}`}>
      <span className="font-medium text-ink-soft">
        {label}
        {required && <span className="text-stamp"> *</span>}
      </span>
      <textarea className={inputCls} name={name} rows={2} defaultValue={defaultValue ?? undefined} required={required} placeholder={placeholder} />
      {hint && <span className="text-xs text-ink-muted">{hint}</span>}
    </label>
  );
}

export function SelectField({
  label,
  name,
  defaultValue,
  options,
  hint,
  className,
  value,
  onChange,
}: Omit<BaseField, "placeholder" | "required"> & { value?: string; options: { value: string; label: string }[]; onChange?: (e: React.ChangeEvent<HTMLSelectElement>) => void }) {
  return (
    <label className={`flex flex-col gap-1 text-sm ${className ?? ""}`}>
      <span className="font-medium text-ink-soft">{label}</span>
      {/* key: React uebernimmt bei <select> eine geaenderte Vorgabe nicht (anders als bei input/textarea); nach dem Speichern stuende sonst wieder der alte Wert da. */}
      <select key={defaultValue ?? ""} className={inputCls} name={name} {...(value !== undefined ? { value } : { defaultValue: defaultValue ?? options[0]?.value })} onChange={onChange}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {hint && <span className="text-xs text-ink-muted">{hint}</span>}
    </label>
  );
}

export function CheckboxField({
  label,
  name,
  defaultChecked,
  hint,
  checked,
  onChange,
}: {
  label: string;
  name: string;
  defaultChecked?: boolean;
  hint?: string;
  checked?: boolean;
  onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" name={name} {...(checked !== undefined ? { checked } : { defaultChecked })} onChange={onChange} className="mt-1 h-4 w-4 rounded-[var(--radius-control)] border-rule-strong" />
      <span>
        <span className="font-medium text-ink-soft">{label}</span>
        {hint && <span className="block text-xs text-ink-muted">{hint}</span>}
      </span>
    </label>
  );
}

export function SubmitButton({ children }: { children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="rounded-md bg-pen px-5 py-2.5 text-sm font-medium text-on-accent hover:bg-pen-strong disabled:opacity-60"
    >
      {pending ? "Speichern…" : children}
    </button>
  );
}

export function ErrorBanner({ message }: { message?: string }) {
  if (!message) return null;
  return <div className="rounded-md border border-stamp/30 bg-stamp/10 p-3 text-sm whitespace-pre-line text-stamp">{message}</div>;
}
