"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import { useRef, useState } from "react";
import { discardIncomeAction, reopenIncomeAction } from "@/app/actions/income";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";

/** Uebernommene Einnahme wieder oeffnen (Storno im Journal, danach Entwurf). */
export function ReopenIncome({ id, accounting }: { id: string; accounting: boolean }) {
  const mayEdit = useMayEdit();
  const action = useAction();
  const [reason, setReason] = useState("");
  const dialog = useRef<ConfirmDialogHandle>(null);
  const label = accounting ? "Buchung aufheben" : "Wieder bearbeiten";
  if (!mayEdit) return null;
  return (
    <div className="space-y-2">
      <Button variant="secondary" disabled={action.pending} onClick={() => dialog.current?.open()} className="min-h-11 sm:min-h-0">
        {label}
      </Button>
      <ActionNote note={action.note} />
      <ConfirmDialog
        ref={dialog}
        title={`${label}?`}
        message={
          <div className="space-y-2">
            <p>Danach kannst du die Angaben ändern und neu übernehmen. {accounting ? "Die alte Buchung bleibt als storniert sichtbar." : ""} Was war falsch?</p>
            <input className={`${inputCls} w-full min-w-0`} aria-label="Grund" placeholder="Zum Beispiel: falscher Betrag erfasst" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        }
        confirmLabel={label}
        confirmDisabled={reason.trim().length < 10}
        onConfirm={() => action.run(() => reopenIncomeAction(id, reason))}
      />
    </div>
  );
}

export function RestoreIncome({ id }: { id: string }) {
  const mayEdit = useMayEdit();
  const action = useAction();
  if (!mayEdit) return null;
  return (
    <div className="space-y-2">
      <Button variant="primary" disabled={action.pending} onClick={() => action.run(() => discardIncomeAction(id, false))}>
        Wiederherstellen
      </Button>
      <ActionNote note={action.note} />
    </div>
  );
}
