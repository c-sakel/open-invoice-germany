"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { reverseEntryAction } from "@/app/actions/accounting";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { dayLabel, entryNumber } from "./accounting-ui";

/** Gegenbuchung einer Handbuchung bzw. von Hand gelösten Buchung (Pflichtgrund). Fällt der Monat in eine geschlossene Periode, nennt die Meldung den verschobenen Tag. */
export function ReverseEntryButton({ entryId, label }: { entryId: string; label: string }) {
  const router = useRouter();
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [busy, start] = useTransition();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [refreshNeeded, setRefreshNeeded] = useState(false);

  function confirm() {
    setError(null);
    start(async () => {
      const r = await reverseEntryAction({ entryId, reason });
      if (!r.ok) return setError(r.error);
      dialog.current?.close();
      setReason("");
      const nr = entryNumber(r.data.seq, r.data.fiscalYear);
      if (r.data.shifted) {
        setInfo(`Gegenbuchung ${nr} am ${dayLabel(r.data.bookingDay)}: Der Monat der Buchung ist geschlossen, die Gegenbuchung steht im nächsten offenen Monat.`);
        setRefreshNeeded(true);
      } else {
        setInfo(`Gegenbuchung ${nr} erstellt.`);
        router.refresh();
      }
    });
  }

  return (
    <span className="inline-flex flex-col gap-1">
      <Button variant="secondary" size="sm" disabled={busy || info !== null} onClick={() => dialog.current?.open()}>
        Gegenbuchen
      </Button>
      {info && (
        <span role="status" className="text-xs text-ink-soft">
          {info}
          {refreshNeeded && (
            <Button variant="quiet" size="sm" onClick={() => router.refresh()}>
              Liste aktualisieren
            </Button>
          )}
        </span>
      )}
      <ConfirmDialog
        ref={dialog}
        size="md"
        title={`Buchung ${label} gegenbuchen?`}
        message={
          <div className="space-y-2">
            <p>Die Buchung bleibt bestehen; es wird eine Gegenbuchung erstellt. Danach kann sie neu von Hand gebucht werden.</p>
            <label className="flex flex-col gap-1 text-xs text-ink-muted">
              Grund (10 bis 500 Zeichen)
              <textarea value={reason} rows={3} maxLength={500} onChange={(e) => setReason(e.target.value)} className={inputCls} />
            </label>
            <ErrorBanner message={error ?? undefined} />
          </div>
        }
        confirmLabel="Gegenbuchen"
        confirmDisabled={reason.trim().length < 10}
        busy={busy}
        onConfirm={confirm}
      />
    </span>
  );
}
