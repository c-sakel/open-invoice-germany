"use client";

import { buttonClass } from "@/components/ui/Button";
import { useActionState, useEffect, useRef } from "react";
import type { ActionResult } from "@/app/actions/result";
import { ActionForm } from "@/components/forms/ActionForm";
import type { DocLanguage, DocStrings } from "@/lib/i18n/doc";

const initialState: ActionResult = { ok: false };

/** Annehmen oder Ablehnen. `decide` ist die oeffentliche Aktion der Seite (Annahme-Link oder Kundenportal). */
export function DecisionForm({
  decide,
  seen,
  lang,
  strings,
}: {
  decide: (prev: ActionResult, fd: FormData) => Promise<ActionResult>;
  seen: string;
  lang: DocLanguage;
  strings: DocStrings["publicOffer"]["form"];
}) {
  const [state, action, pending] = useActionState<ActionResult, FormData>(decide, initialState);
  // Nach der Antwort verschwindet das Formular; die Bestaetigung steht oben, am Handy sonst ausserhalb des Bildes.
  const sent = useRef(false);
  useEffect(() => {
    if (pending) sent.current = true;
  }, [pending]);
  useEffect(
    () => () => {
      if (sent.current) window.scrollTo({ top: 0 });
    },
    [],
  );

  return (
    <ActionForm action={action} state={state} className="space-y-4 card p-5">
      <input type="hidden" name="lang" value={lang} />
      <input type="hidden" name="seen" value={seen} />
      <h2 className="font-semibold text-ink">{strings.heading}</h2>

      {state.error && <div className="rounded-md bg-stamp-tint/12 p-3 text-sm text-stamp">{state.error}</div>}

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">
          {strings.name} <span className="text-stamp">*</span>
        </span>
        <input name="name" required className="rounded-md border border-rule-strong px-3 py-2 text-sm" />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">{strings.email}</span>
        <input name="email" type="email" className="rounded-md border border-rule-strong px-3 py-2 text-sm" />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">{strings.comment}</span>
        <textarea name="comment" rows={3} className="rounded-md border border-rule-strong px-3 py-2 text-sm" />
      </label>

      <div className="flex flex-wrap gap-3 pt-2">
        <button
          type="submit"
          name="decision"
          value="ACCEPTED"
          disabled={pending}
          className={buttonClass("primary")}
        >
          {pending ? strings.saving : strings.accept}
        </button>
        <button
          type="submit"
          name="decision"
          value="REJECTED"
          disabled={pending}
          className={buttonClass("danger")}
        >
          {pending ? strings.saving : strings.reject}
        </button>
      </div>
    </ActionForm>
  );
}
