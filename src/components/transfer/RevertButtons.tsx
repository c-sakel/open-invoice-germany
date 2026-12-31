"use client";

import { useRef, useState, useTransition } from "react";
import { revertTransferAction } from "@/app/actions/transfer";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { ErrorBanner } from "@/components/forms/fields";

/** "Zurücknehmen" fuer die ganze Datei oder eine Ueberweisung daraus, mit Rueckfrage. */
export function RevertButton({ orderId, itemId = null, name }: { orderId: string; itemId?: string | null; name?: string }) {
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  const whole = itemId === null;
  const confirm = () =>
    start(async () => {
      try {
        const res = await revertTransferAction(orderId, itemId);
        setError(res.ok ? undefined : res.error);
      } catch {
        setError("Keine Antwort vom Server. Bitte die Seite neu laden.");
      }
    });
  return (
    <>
      <Button variant={whole ? "secondary" : "danger-quiet"} size="sm" disabled={busy} aria-label={whole ? undefined : `Überweisung an ${name} zurücknehmen`} onClick={() => dialog.current?.open()}>
        {whole ? "Datei zurücknehmen" : "Zurücknehmen"}
      </Button>
      <ErrorBanner message={error} />
      <ConfirmDialog
        ref={dialog}
        title={whole ? "Datei zurücknehmen?" : `Überweisung an ${name} zurücknehmen?`}
        message={
          <>
            <p>Nur zurücknehmen, wenn die Bank {whole ? "die Datei nicht ausführt" : "diese Überweisung nicht ausführt"}. Eine schon hochgeladene Datei bitte zuerst im Onlinebanking löschen, sonst wird doppelt bezahlt.</p>
            {whole ? null : <p className="mt-2">Die Datei lässt sich danach nicht mehr herunterladen.</p>}
          </>
        }
        confirmLabel="Zurücknehmen"
        tone="danger"
        onConfirm={confirm}
      />
    </>
  );
}
