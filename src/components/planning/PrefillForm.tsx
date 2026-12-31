"use client";

import { useActionState } from "react";
import { prefillPlanAction } from "@/app/actions/plan";
import type { ActionResult } from "@/app/actions/result";
import { ActionForm } from "@/components/forms/ActionForm";
import { CheckboxField, ErrorBanner, SubmitButton, TextField } from "@/components/forms/fields";

const START: ActionResult = { ok: false };

/** Plan aus den Ist-Werten des Vorjahres mit Auf- oder Abschlag. */
export function PrefillForm({ year, hasPlan }: { year: number; hasPlan: boolean }) {
  const [state, action] = useActionState(prefillPlanAction, START);
  return (
    <ActionForm action={action} state={state} className="max-w-md space-y-3">
      <input type="hidden" name="year" value={year} />
      <ErrorBanner message={state.error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Einnahmen ändern um (%)" name="incomePercent" defaultValue="0" maxLength={8} autoComplete="off" hint="Zum Beispiel 5 oder -3,5" />
        <TextField label="Ausgaben ändern um (%)" name="expensePercent" defaultValue="0" maxLength={8} autoComplete="off" />
      </div>
      {hasPlan ? <CheckboxField label="Vorhandenen Plan ersetzen" name="replace" hint="Deine jetzigen Planwerte für dieses Jahr gehen dabei verloren." /> : null}
      <SubmitButton>{`Aus ${year - 1} übernehmen`}</SubmitButton>
    </ActionForm>
  );
}
