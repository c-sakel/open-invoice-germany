"use client";

import type { ReactNode } from "react";
import { inputCls } from "@/components/forms/fields";
import { taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import { TAX_CODE_LABEL, taxCodesForFlow } from "../accounting-ui";
import type { CashFlow, CategoryOption } from "../bank-cash-ui";

export function Field({ label, hint, children, className = "" }: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={`flex min-w-0 flex-col gap-1 text-sm ${className}`}>
      <span className="font-medium text-ink-soft">{label}</span>
      {children}
      {hint ? <span className="text-xs text-ink-muted">{hint}</span> : null}
    </label>
  );
}

/** Betrag gross und gut zu treffen, am Handy mit Zifferntastatur. */
export function AmountField({ label = "Betrag", value, onChange, autoFocus = false }: { label?: string; value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <Field label={label}>
      <span className="relative">
        <input
          inputMode="decimal"
          autoComplete="off"
          // Der Nutzer hat eben auf „Einnahme“ oder „Ausgabe“ getippt: das Betragsfeld ist der naechste Schritt.
          autoFocus={autoFocus}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="0,00"
          className={`${inputCls} w-full pr-10 text-right text-2xl! font-bold tabular-nums`}
        />
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-3.5 grid place-items-center text-lg text-ink-muted">
          €
        </span>
      </span>
    </Field>
  );
}

const MAIN: Readonly<Record<CashFlow, readonly { code: string; label: string }[]>> = {
  OUT: [
    { code: "VST19", label: "19 %" },
    { code: "VST7", label: "7 %" },
    { code: "NO_VST", label: "Ohne Steuer" },
  ],
  IN: [
    { code: "UST19", label: "19 %" },
    { code: "UST7", label: "7 %" },
  ],
};

function usual(category: CategoryOption | undefined, flow: CashFlow): string {
  const code = category?.defaultTaxCode ?? null;
  if (code === null) return "Wie üblich (ohne Steuer)";
  const main = MAIN[flow].find((m) => m.code === code)?.label;
  const rate = taxCodeByValue(code)?.rateBasisPoints ?? 0;
  return `Wie üblich (${main ?? (rate > 0 ? `${rate / 100} %` : "ohne Steuer")})`;
}

/** Steuersatz in Alltagssprache; die seltenen Schluessel stehen darunter. */
export function TaxSelect({ flow, category, value, onChange }: { flow: CashFlow; category: CategoryOption | undefined; value: string; onChange: (code: string) => void }) {
  const main = MAIN[flow];
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={`${inputCls} w-full min-w-0`}>
      <option value="">{usual(category, flow)}</option>
      {main.map((m) => (
        <option key={m.code} value={m.code}>
          {m.label}
        </option>
      ))}
      <optgroup label="Sonderfälle">
        {taxCodesForFlow(flow)
          .filter((t) => !main.some((m) => m.code === t.code))
          .map((t) => (
            <option key={t.code} value={t.code}>
              {TAX_CODE_LABEL[t.code]}
            </option>
          ))}
      </optgroup>
    </select>
  );
}
