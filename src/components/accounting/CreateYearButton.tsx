"use client";

import { createYearLikeLastAction } from "@/app/actions/accounting";
import { IfAllowed, IfDenied } from "@/components/auth/RoleProvider";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";

interface Props {
  year: number;
  variant?: "primary" | "secondary";
  className?: string;
}

/** Ein Knopf an jeder Stelle, an der das neue Geschäftsjahr fehlt: gleich anlegen statt in die Einstellungen zu schicken. */
export function CreateYearButton({ year, variant = "primary", className = "" }: Props) {
  const { run, pending, note } = useAction();
  return (
    <>
      <IfAllowed href="/einstellungen">
        <div className="space-y-2">
          <Button variant={variant} size="sm" className={`min-h-11 ${className}`} disabled={pending} onClick={() => run(() => createYearLikeLastAction({ year }), (r) => (r.ok ? { ok: true, text: `Geschäftsjahr ${year} ist angelegt.` } : undefined))}>
            {pending ? "Wird angelegt…" : `${year} anlegen, alles wie ${year - 1}`}
          </Button>
          <ActionNote note={note} />
        </div>
      </IfAllowed>
      <IfDenied href="/einstellungen">
        <p className="text-ink-muted">Anlegen kann das nur, wer den Inhaber-Zugang hat.</p>
      </IfDenied>
    </>
  );
}
