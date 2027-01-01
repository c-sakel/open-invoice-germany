"use client";

import { useState } from "react";
import { approveProcedureDocAction } from "@/app/actions/procedure-doc";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";

interface Props {
  /** Nummer der Fassung, die entsteht. */
  version: number;
  name: string;
  today: string;
  /** Frühestes „Gültig ab“: Beginn der letzten Fassung. */
  earliest: string | null;
  openAnswers: number;
}

export function ApproveForm({ version, name: defaultName, today, earliest, openAnswers }: Props) {
  const { run, pending, note } = useAction();
  const [name, setName] = useState(defaultName);
  const [validFrom, setValidFrom] = useState(today);
  const [reason, setReason] = useState(version === 1 ? "Erste Fassung" : "");
  const [confirmed, setConfirmed] = useState(false);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (confirmed) run(() => approveProcedureDocAction({ version, name, validFrom, reason, confirmed }));
      }}
    >
      <p className="text-sm text-ink-soft">
        Mit der Freigabe wird Fassung {version} als PDF abgelegt. Sie lässt sich danach nicht mehr ändern. Läuft später etwas anders, gibst du einfach eine neue Fassung frei.
      </p>
      {openAnswers > 0 && (
        <p className="rounded-md bg-seal-tint/12 p-3 text-sm text-seal">
          {openAnswers === 1 ? "Eine Angabe ist" : `${openAnswers} Angaben sind`} noch offen. Du kannst trotzdem freigeben, im Dokument steht dort dann „Offen, noch zu klären“.
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink-soft">Freigegeben von</span>
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} placeholder="Vor- und Nachname" autoComplete="name" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink-soft">Gültig ab</span>
          <input className={inputCls} type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} required max={today} min={earliest ?? undefined} />
          <span className="text-xs text-ink-muted">Seit wann läuft es so?</span>
        </label>
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="font-medium text-ink-soft">Anlass</span>
          <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={2} maxLength={300} placeholder="z. B. neue Mitarbeiterin, Belege werden jetzt gescannt" />
        </label>
      </div>
      <label className="flex min-h-11 items-start gap-2.5 text-sm">
        <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        <span>Ich habe den Entwurf gelesen. So läuft es bei uns wirklich, und wir halten uns daran.</span>
      </label>
      <ActionNote note={note} />
      <Button type="submit" variant="primary" disabled={pending || !confirmed}>
        {pending ? "Wird abgelegt…" : `Fassung ${version} freigeben`}
      </Button>
    </form>
  );
}
