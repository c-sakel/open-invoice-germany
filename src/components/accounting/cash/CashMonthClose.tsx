"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { closePeriodAction } from "@/app/actions/accounting";
import { ErrorBanner } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";

/** Monat abschliessen: schliesst den ganzen Buchhaltungsmonat, nicht nur die Kasse. Das steht vor dem Klick da. */
export function CashMonthClose({ year, month, label, running }: { year: number; month: number; label: string; running: boolean }) {
  const router = useRouter();
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function confirm() {
    setError(null);
    start(async () => {
      const r = await closePeriodAction({ year, month });
      if (!r.ok) return setError(r.error);
      dialog.current?.close();
      router.refresh();
    });
  }

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        disabled={running}
        title={running ? "Der Monat läuft noch." : undefined}
        onClick={() => {
          setError(null);
          dialog.current?.open();
        }}
      >
        Monat abschließen
      </Button>
      <ConfirmDialog
        ref={dialog}
        size="md"
        title={`${label} abschließen?`}
        message={
          <div className="space-y-2">
            <p>Danach kann in diesem Monat nichts mehr gebucht werden. Das gilt für die ganze Buchhaltung, also auch für Bank und Belege, nicht nur für die Kasse.</p>
            <p>Zähl am besten vorher die Kasse und prüf, ob alle Belege und Kontobewegungen des Monats gebucht sind. Unter „Monate“ in der Buchhaltung kannst du ihn mit einem Grund wieder öffnen.</p>
            <ErrorBanner message={error ?? undefined} />
          </div>
        }
        confirmLabel="Abschließen"
        busy={busy}
        onConfirm={confirm}
      />
    </>
  );
}
