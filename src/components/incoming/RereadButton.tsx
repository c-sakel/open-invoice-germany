"use client";

import { rereadIncomingAction } from "@/app/actions/incoming-reread";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";

export function RereadButton({ count, batch }: { count: number; batch: number }) {
  const { run, pending, note } = useAction();
  return (
    <IfAllowed>
      <div className="space-y-1">
        <Button type="button" variant="secondary" disabled={pending} onClick={() => run(rereadIncomingAction)}>
          {count === 1 ? "1 Beleg ohne Betrag neu auslesen" : `${count} Belege ohne Betrag neu auslesen`}
        </Button>
        {count > batch && <p className="text-xs text-ink-muted">Je Klick werden {batch} Belege gelesen.</p>}
        {note && (
          <p role={note.ok ? "status" : "alert"} className={`text-sm ${note.ok ? "text-ledger" : "text-stamp"}`}>
            {note.text}
          </p>
        )}
      </div>
    </IfAllowed>
  );
}
