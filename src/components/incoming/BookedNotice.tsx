"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { undoReceiptBookingAction } from "@/app/actions/accounting-incoming";
import { entryNumber } from "@/components/accounting/accounting-ui";
import { Button } from "@/components/ui/Button";
import type { BookedNoticeDto } from "./incoming-book-core";

/**
 * Meldung nach dem Buchen, auch noch auf dem naechsten Beleg: was gebucht wurde und „Rückgängig“ (Storno). Ohne `booked`
 * (nicht mehr gebucht) bleibt nur die Rueckmeldung stehen, dass die Buchung zurueckgenommen ist.
 */
export function BookedNotice({ id, booked }: { id: string; booked: BookedNoticeDto | null }) {
  const mayEdit = useMayEdit();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [undone, setUndone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function undo() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await undoReceiptBookingAction(id);
      if (r.ok) {
        setUndone(true);
        router.refresh();
      } else setError(r.error);
    } catch {
      setError("Keine Antwort vom Server. Bitte im Beleg nachsehen, ob er noch gebucht ist.");
    } finally {
      setBusy(false);
    }
  }

  if (!undone && booked === null) return null;
  if (!mayEdit) return null;
  return (
    <div className="space-y-1 card px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p role="status" className="min-w-0 text-ink [overflow-wrap:anywhere]">
          {undone || booked === null ? (
            <>
              Buchung zurückgenommen.{" "}
              <AllowedLink href={`/eingang/${id}`} className="font-medium text-pen underline">
                Zum Beleg
              </AllowedLink>
            </>
          ) : (
            <>
              <span aria-hidden="true" className="text-ledger">
                ✓{" "}
              </span>
              Gebucht:{" "}
              <AllowedLink href={`/eingang/${id}`} className="font-medium underline">
                {booked.label || "Beleg"}
              </AllowedLink>{" "}
              <span className="text-ink-muted">
                (Nr. {entryNumber(booked.seq, booked.fiscalYear)}
                {booked.linked ? ", mit Bankzahlung verknüpft" : ""})
              </span>
            </>
          )}
        </p>
        {undone ? null : (
          <Button variant="secondary" size="sm" className="min-h-11" disabled={busy} onClick={() => void undo()}>
            {busy ? "Wird zurückgenommen …" : "Rückgängig"}
          </Button>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-stamp">
          {error}
        </p>
      ) : null}
    </div>
  );
}
