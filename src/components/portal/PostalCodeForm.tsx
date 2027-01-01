"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/Button";
import { ActionForm } from "@/components/forms/ActionForm";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import type { ActionResult } from "@/app/actions/result";

/** Abfrage der Postleitzahl vor dem Kundenportal. */
export function PostalCodeForm({
  enter,
  strings,
}: {
  enter: (prev: ActionResult, fd: FormData) => Promise<ActionResult>;
  strings: { heading: string; intro: string; label: string; submit: string; checking: string };
}) {
  const [state, action, pending] = useActionState<ActionResult, FormData>(enter, { ok: false });
  return (
    <ActionForm action={action} state={state} className="card space-y-4 p-6">
      <h1 className="text-xl font-bold leading-tight text-ink">{strings.heading}</h1>
      <p className="text-sm text-ink-soft">{strings.intro}</p>
      <ErrorBanner message={state.error} />
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">{strings.label}</span>
        <input name="postalCode" required maxLength={20} autoComplete="postal-code" autoFocus className={inputCls} />
      </label>
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? strings.checking : strings.submit}
      </Button>
    </ActionForm>
  );
}
