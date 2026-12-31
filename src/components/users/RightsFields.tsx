"use client";

/** Rolle, Ablauf und 2FA-Pflicht: dieselben Felder beim Einladen und beim Aendern. */
import { inputCls } from "@/components/forms/fields";
import { ROLES, ROLE_HINTS, ROLE_LABELS, type Role } from "@/lib/auth/roles";

export interface Rights {
  role: Role;
  accessUntil: string;
  totpRequired: boolean;
}

export function RightsFields({ value, onChange, name, today }: { value: Rights; onChange: (v: Rights) => void; name: string; today: string }) {
  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium text-ink-soft">Was darf die Person?</legend>
        {[...ROLES].reverse().map((r) => (
          <label key={r} className="flex cursor-pointer gap-3 rounded-md border border-rule p-3 text-sm has-checked:border-pen has-checked:bg-pen-wash">
            <input
              type="radio"
              name={`${name}-role`}
              className="mt-0.5"
              checked={value.role === r}
              onChange={() => onChange({ ...value, role: r, accessUntil: r === "INHABER" ? "" : value.accessUntil })}
            />
            <span>
              <span className="block font-medium text-ink">{ROLE_LABELS[r]}</span>
              <span className="block text-ink-muted">{ROLE_HINTS[r]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {value.role !== "INHABER" && (
        <label className="flex flex-col gap-1 text-sm sm:max-w-xs">
          <span className="font-medium text-ink-soft">Zugang bis (optional)</span>
          <input type="date" className={inputCls} min={today} value={value.accessUntil} onChange={(e) => onChange({ ...value, accessUntil: e.target.value })} />
          <span className="text-xs text-ink-muted">Danach ist keine Anmeldung mehr möglich. Leer heißt unbegrenzt.</span>
        </label>
      )}
      <label className="flex gap-3 text-sm">
        <input type="checkbox" className="mt-0.5" checked={value.totpRequired} onChange={(e) => onChange({ ...value, totpRequired: e.target.checked })} />
        <span>
          <span className="block font-medium text-ink">Zwei-Faktor-Anmeldung verlangen</span>
          <span className="block text-ink-muted">Die Person muss zuerst eine Authenticator-App einrichten. Vorher sieht sie nichts.</span>
        </span>
      </label>
    </div>
  );
}
