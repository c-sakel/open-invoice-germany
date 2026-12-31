"use client";

import { useActionState } from "react";
import { setManualBalanceAction } from "@/app/actions/forecast";
import type { ActionResult } from "@/app/actions/result";
import { ActionForm } from "@/components/forms/ActionForm";
import { ErrorBanner, SubmitButton, TextField } from "@/components/forms/fields";

const START: ActionResult = { ok: false };

/** Heutiger Stand aller Bankkonten zusammen. */
export function BalanceForm() {
  const [state, action] = useActionState(setManualBalanceAction, START);
  return (
    <ActionForm action={action} state={state} className="max-w-sm space-y-3">
      <ErrorBanner message={state.error} />
      <TextField label="Alle Bankkonten zusammen, heute (Euro)" name="balance" required maxLength={16} autoComplete="off" placeholder="2.500,00" hint="Nur für diese Vorschau. Es wird nichts gebucht." />
      <SubmitButton>Kontostand übernehmen</SubmitButton>
    </ActionForm>
  );
}
