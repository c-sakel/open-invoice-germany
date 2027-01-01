"use client";

import { useState } from "react";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";
import type { ActionResult } from "@/app/actions/result";

interface Props {
  /** Knopf, der das Feld oeffnet. */
  label: string;
  /** Wovon die Rede ist, fuer Vorleseprogramme. */
  about: string;
  fieldLabel: string;
  placeholder?: string;
  submitLabel: string;
  required?: boolean;
  /** Server-Aktion mit den festen Angaben; der Text kommt hinzu. */
  submit: (text: string) => Promise<ActionResult>;
}

/** Ein Knopf, der nach einem Satz fragt: Erklaerung, Grund oder Bemerkung. Gespeichertes bleibt unveraendert stehen. */
export function ReasonForm({ label, about, fieldLabel, placeholder, submitLabel, required = true, submit }: Props) {
  const { run, pending, note } = useAction();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (!open) {
    return (
      <div className="space-y-2">
        <ActionNote note={note} />
        <Button variant="secondary" size="sm" aria-label={`${about}: ${label}`} onClick={() => setOpen(true)}>
          {label}
        </Button>
      </div>
    );
  }
  return (
    <form
      className="w-full space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => submit(text.trim()),
          (r) => {
            if (r.ok) {
              setOpen(false);
              setText("");
            }
          },
        );
      }}
    >
      <ActionNote note={note} />
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">{fieldLabel}</span>
        <textarea autoFocus rows={2} required={required} minLength={required ? 5 : undefined} maxLength={500} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} className={inputCls} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" size="sm" disabled={pending}>
          {pending ? "Speichert …" : submitLabel}
        </Button>
        <Button type="button" variant="quiet" size="sm" disabled={pending} onClick={() => setOpen(false)}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
