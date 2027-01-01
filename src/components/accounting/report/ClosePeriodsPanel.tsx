"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { closePeriodAction } from "@/app/actions/accounting";
import { ErrorBanner } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { monthLabel, monthsLabel } from "./vat-prepare-ui";

interface Month {
  year: number;
  month: number;
  closed: boolean;
}

interface Props {
  months: readonly Month[];
  /** Fester Text, warum noch nicht abgeschlossen werden kann; null = möglich. Die Prüfung selbst macht der Server. */
  blockText: string | null;
  /** Hinweise auf Offenes, das den Abschluss nicht verhindert. */
  openHints: readonly string[];
}

/** Monate eines Voranmeldungszeitraums der Reihe nach schließen (vorhandene Action je Monat); hält beim ersten Fehler an. */
export function ClosePeriodsPanel({ months, blockText, openHints }: Props) {
  const router = useRouter();
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [closedNow, setClosedNow] = useState<string[]>([]);
  const isClosed = (m: Month): boolean => m.closed || closedNow.includes(monthLabel(m));
  const open = months.filter((m) => !isClosed(m));

  function close() {
    setError(null);
    start(async () => {
      for (const m of open) {
        const r = await closePeriodAction({ year: m.year, month: m.month });
        if (!r.ok) {
          setError(`${monthLabel(m)}: ${r.error}`);
          break;
        }
        setClosedNow((v) => [...v, monthLabel(m)]);
      }
      dialog.current?.close();
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <ul className="divide-y divide-rule text-sm" aria-label="Monate">
        {months.map((m) => (
          <li key={monthLabel(m)} className="flex items-center justify-between gap-3 py-2">
            <span>{monthLabel(m)}</span>
            <span className={isClosed(m) ? "font-medium text-ledger" : "text-ink-muted"}>{isClosed(m) ? "✓ Abgeschlossen" : "Offen"}</span>
          </li>
        ))}
      </ul>
      <ErrorBanner message={error ?? undefined} />
      {open.length === 0 ? (
        <>
          <p role="status" className="font-medium">
            Fertig. Dieser Zeitraum ist abgeschlossen.
          </p>
          <AllowedLink href="/" className="font-medium text-pen hover:underline">
            Zur Startseite
          </AllowedLink>
        </>
      ) : (
        <>
          <Button variant="primary" className="min-h-11 w-full sm:w-auto" disabled={busy || blockText !== null} onClick={() => dialog.current?.open()}>
            {`${monthsLabel(open)} abschließen`}
          </Button>
          {blockText !== null && (
            <p role="status" className="text-sm text-stamp" data-block>
              {blockText}
            </p>
          )}
        </>
      )}
      <ConfirmDialog
        ref={dialog}
        title={`${monthsLabel(open)} abschließen?`}
        message={
          <div className="space-y-2">
            <p>Danach kannst du in dieser Zeit nichts mehr buchen oder ändern. Wieder öffnen geht unter „Perioden“, nur mit Begründung.</p>
            {openHints.length > 0 && (
              <div>
                <p className="font-medium text-stamp">Noch offen:</p>
                <ul className="list-disc pl-5">
                  {openHints.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        }
        confirmLabel="Abschließen"
        busy={busy}
        onConfirm={close}
      />
    </div>
  );
}
