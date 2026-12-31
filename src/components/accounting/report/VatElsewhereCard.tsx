"use client";

/**
 * „Schon woanders abgegeben“: offene Umsatzsteuer-Meldungen, die im alten Programm oder über die Kanzlei abgegeben wurden, aus den
 * Erinnerungen nehmen; mit Bestätigung und Rückgängig. Nur ein Vermerk, gesendet wird nichts.
 */
import { useRef, useState } from "react";
import { setVatElsewhereAction } from "@/app/actions/accounting-report";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { dayLabel } from "@/components/accounting/accounting-ui";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";
import type { VatElsewhere, VatReturnRef } from "@/domain/accounting/report/vat/elsewhere";
import type { OpenVatReturn } from "@/domain/accounting/report/vat/open-returns";
import { periodLabel } from "./report-ui";

const name = (r: VatReturnRef): string => (r.kind === "SVZ" ? `Sondervorauszahlung ${r.year}` : `${periodLabel(r.period)} ${r.year}`);
const keyOf = (r: VatReturnRef): string => `${r.kind}-${r.year}-${r.period}`;
const ROW = "flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between";

export function VatElsewhereCard({ open, elsewhere }: { open: OpenVatReturn[]; elsewhere: VatElsewhere[] }) {
  const { run, pending, note } = useAction();
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [asked, setAsked] = useState<VatReturnRef | null>(null);
  if (open.length === 0 && elsewhere.length === 0) return null;
  const save = (r: VatReturnRef, done: boolean): void => run(() => setVatElsewhereAction({ kind: r.kind, year: r.year, period: r.period, done }));

  return (
    <details className="rounded-[var(--radius-card)] border border-rule bg-sheet print:hidden" open={open.some((r) => r.overdue) || undefined}>
      <summary className="min-h-11 cursor-pointer px-4 py-3 font-medium sm:px-5">Schon im alten Programm oder über die Kanzlei abgegeben?</summary>
      <div className="px-4 pb-3 sm:px-5">
        <p className="text-sm text-ink-soft">Dann sag es hier. Wir erinnern dich nicht mehr an diesen Zeitraum. Es wird nichts gesendet.</p>
        <ActionNote note={note} />
        <ul className="divide-y divide-rule text-sm">
          {open.map((r) => (
            <li key={keyOf(r)} className={ROW}>
              <span>
                <span className="font-medium">{name(r)}</span>
                <span className={`block ${r.overdue ? "text-stamp" : "text-ink-muted"}`}>{r.overdue ? `Frist war am ${dayLabel(r.due)}` : `Abgabe bis ${dayLabel(r.due)}`}</span>
              </span>
              <IfAllowed>
                <Button
                  variant="secondary"
                  className="min-h-11 w-full sm:w-auto"
                  disabled={pending}
                  aria-label={`${name(r)}: schon woanders abgegeben`}
                  onClick={() => {
                    setAsked(r);
                    dialog.current?.open();
                  }}
                >
                  Schon woanders abgegeben
                </Button>
              </IfAllowed>
            </li>
          ))}
          {elsewhere.map((r) => (
            <li key={keyOf(r)} className={ROW}>
              <span>
                <span className="font-medium">{name(r)}</span>
                <span className="block text-ledger">✓ Woanders abgegeben, vermerkt am {dayLabel(r.markedOn)}</span>
              </span>
              <IfAllowed>
                <Button variant="quiet" className="min-h-11 w-full sm:w-auto" disabled={pending} aria-label={`${name(r)}: rückgängig`} onClick={() => save(r, false)}>
                  Rückgängig
                </Button>
              </IfAllowed>
            </li>
          ))}
        </ul>
      </div>
      <ConfirmDialog
        ref={dialog}
        title={asked ? `${name(asked)} schon abgegeben?` : "Schon abgegeben?"}
        message="Bestätige nur, wenn die Meldung wirklich beim Finanzamt ist. Du kannst das jederzeit rückgängig machen."
        confirmLabel="Ja, schon abgegeben"
        onConfirm={() => asked && save(asked, true)}
      />
    </details>
  );
}
