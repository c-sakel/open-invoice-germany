"use client";

/** Regelmaessige Ausgabe anlegen oder aendern. */
import { useActionState } from "react";
import { saveExpenseAction } from "@/app/actions/expense";
import type { ActionResult } from "@/app/actions/result";
import { ActionForm } from "@/components/forms/ActionForm";
import { CheckboxField, ErrorBanner, SelectField, SubmitButton, TextAreaField, TextField } from "@/components/forms/fields";
import { optionText } from "@/components/cost-center/cost-center-ui";
import type { CostCenterOption } from "@/domain/cost-center/manage";
import { fromCents } from "@/lib/editor/parse";
import { EXPENSE_INTERVAL_LABELS, EXPENSE_INTERVALS, type ExpenseInterval, type ExpenseSource } from "@/schemas/expense";

const START: ActionResult = { ok: false };

export interface ExpenseFormValues {
  name: string;
  interval: ExpenseInterval;
  amountCents: number | null;
  nextDue: string;
  receiptExpected: boolean;
  cancelNote: string | null;
  remindOn: string | null;
  costCenterId?: string | null;
}

export function ExpenseForm({ id, source, values, costCenters = [] }: { id?: string; source?: ExpenseSource; values: ExpenseFormValues; costCenters?: readonly CostCenterOption[] }) {
  const [state, action] = useActionState(saveExpenseAction, START);
  return (
    <ActionForm action={action} state={state} className="space-y-4">
      <ErrorBanner message={state.error} />
      {state.ok && state.message ? <p role="status" className="rounded-md bg-pen-wash p-3 text-sm text-ink">{state.message}</p> : null}
      {id ? <input type="hidden" name="id" value={id} /> : null}
      {source ? (
        <>
          <input type="hidden" name="sourceKind" value={source.kind} />
          <input type="hidden" name="sourceId" value={source.id} />
        </>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Lieferant oder Zweck" name="name" required maxLength={120} defaultValue={values.name} placeholder="Miete Büro" className="sm:col-span-2" />
        <TextField label="Betrag in Euro (brutto)" name="amount" required maxLength={16} defaultValue={values.amountCents === null ? "" : fromCents(values.amountCents)} placeholder="49,00" />
        <SelectField label="Kommt" name="interval" defaultValue={values.interval} options={EXPENSE_INTERVALS.map((value) => ({ value, label: EXPENSE_INTERVAL_LABELS[value] }))} />
        <TextField label="Nächster Termin" name="nextDue" type="date" required defaultValue={values.nextDue} />
      </div>
      <CheckboxField label="Dazu kommt jedes Mal ein Beleg" name="receiptExpected" defaultChecked={values.receiptExpected} hint="Ausschalten, wenn nur abgebucht wird, zum Beispiel bei der Miete." />
      {costCenters.length > 0 ? (
        <SelectField
          label="Kostenstelle" name="costCenterId" defaultValue={values.costCenterId ?? ""} hint="Wird bei den Belegen dazu vorgeschlagen."
          options={[{ value: "", label: "Keine" }, ...costCenters.map((c) => ({ value: c.id, label: optionText(c) }))]}
        />
      ) : null}
      <details open={values.cancelNote !== null || values.remindOn !== null}>
        <summary className="cursor-pointer text-sm font-medium text-ink">Kündigungsfrist merken</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <TextAreaField label="Notiz" name="cancelNote" defaultValue={values.cancelNote} placeholder="3 Monate zum Jahresende" />
          <TextField label="Erinnern am" name="remindOn" type="date" defaultValue={values.remindOn} />
        </div>
      </details>
      <SubmitButton>{id ? "Speichern" : "Regelmäßige Ausgabe anlegen"}</SubmitButton>
    </ActionForm>
  );
}
