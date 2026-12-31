"use client";

import { useState, useTransition } from "react";
import { dismissExpenseAction, finishReminderAction, setExpenseStatusAction, skipOccurrenceAction } from "@/app/actions/expense";
import type { ActionResult } from "@/app/actions/result";
import { Button, type ButtonVariant } from "@/components/ui/Button";
import type { ExpenseSource } from "@/schemas/expense";

function ActionButton({ run, children, variant = "secondary", label }: { run: () => Promise<ActionResult>; children: string; variant?: ButtonVariant; label?: string }) {
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  return (
    <span className="inline-flex flex-col gap-1">
      <Button
        variant={variant}
        size="sm"
        disabled={busy}
        aria-label={label}
        onClick={() =>
          start(async () => {
            try {
              const res = await run();
              setError(res.ok ? undefined : res.error);
            } catch {
              setError("Keine Antwort vom Server. Bitte die Seite neu laden.");
            }
          })
        }
      >
        {children}
      </Button>
      {error ? <span role="alert" className="text-xs text-stamp">{error}</span> : null}
    </span>
  );
}

export function StatusButtons({ id, status }: { id: string; status: "ACTIVE" | "PAUSED" | "ENDED" }) {
  return (
    <div className="flex flex-wrap gap-2">
      {status === "ACTIVE" ? <ActionButton run={() => setExpenseStatusAction(id, "PAUSED")}>Pausieren</ActionButton> : <ActionButton run={() => setExpenseStatusAction(id, "ACTIVE")}>Fortsetzen</ActionButton>}
      {status === "ENDED" ? null : <ActionButton variant="danger-quiet" run={() => setExpenseStatusAction(id, "ENDED")}>Beenden</ActionButton>}
    </div>
  );
}

export function SkipButton({ id, due, dueText, skipped }: { id: string; due: string; dueText: string; skipped: boolean }) {
  return (
    <ActionButton variant="quiet" label={skipped ? `Termin ${dueText} wieder erwarten` : `Termin ${dueText} fällt aus`} run={() => skipOccurrenceAction(id, due, !skipped)}>
      {skipped ? "Wieder erwarten" : "Fällt aus"}
    </ActionButton>
  );
}

export function ReminderDoneButton({ id, name }: { id: string; name: string }) {
  return <ActionButton label={`Erinnerung zu ${name} erledigt`} run={() => finishReminderAction(id)}>Erledigt</ActionButton>;
}

export function DismissButton({ source, name }: { source: ExpenseSource; name: string }) {
  return <ActionButton variant="quiet" label={`Vorschlag ${name} ablehnen`} run={() => dismissExpenseAction(source)}>Nein</ActionButton>;
}
