"use client";

import { useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { markReportSubmittedAction } from "@/app/actions/accounting-report";
import { ErrorBanner } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { newUuid } from "@/lib/uuid";
import type { ReportKind } from "@/schemas/accounting-report";
import { MARK_CONFIRM_NOTE, REPORT_KIND_LABEL, buildMarkInput, periodKeyFor, periodLabel } from "./report-ui";

export interface SnapshotRowDto {
  id: string;
  /** ISO-Zeitpunkt der Markierung. */
  createdAt: string;
  corrected: boolean;
  formVersion: string;
  partial: boolean;
  valuesSha256: string;
}

interface Props {
  kind: ReportKind;
  year: number;
  /** Voranmeldungs- bzw. Meldezeitraum (`03`, `Q1`); null bei EÜR und Sondervorauszahlung. */
  period: string | null;
  /** Formularjahr des angezeigten Berichts (nur USt-VA und EÜR), sonst null. */
  formYear: number | null;
  /** Werte-Hash des angezeigten Berichts (im versteckten Feld; der Server rechnet neu und vergleicht). */
  valuesSha256: string;
  /** Fester Text, warum die Meldung (noch) nicht markiert werden kann; null = markierbar. */
  blockText: string | null;
  enabled: boolean;
  /** Abweichung zur letzten Meldung: Knopf heißt dann „Berichtigte Meldung markieren“. */
  correctionNeeded: boolean;
  snapshots: readonly SnapshotRowDto[];
  /** Abweichungstabelle (Server-Komponente). */
  children?: ReactNode;
}

function stamp(iso: string): string {
  return new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
}

/** Festgehaltene Meldungen eines Zeitraums, Abweichung zur Neuberechnung und „Als übermittelt markieren“ mit Bestätigung. */
export function SnapshotPanel({ kind, year, period, formYear, valuesSha256, blockText, enabled, correctionNeeded, snapshots, children }: Props) {
  const router = useRouter();
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [key, setKey] = useState(() => newUuid());
  const hasSnapshot = snapshots.length > 0;
  const label = hasSnapshot && correctionNeeded ? "Berichtigte Meldung als übermittelt markieren" : "Als übermittelt markieren";
  const what = `${REPORT_KIND_LABEL[kind]} ${year}${period !== null ? `, ${periodLabel(period)}` : ""}`;

  function mark() {
    setError(null);
    setInfo(null);
    start(async () => {
      const r = await markReportSubmittedAction(buildMarkInput({ kind, year, period, formYear, valuesSha256, idempotencyKey: key }));
      if (r.ok) {
        setInfo(r.data.replayed ? "Unverändert: die Meldung war bereits mit diesen Werten markiert." : r.data.corrected ? "Berichtigte Meldung markiert." : "Als übermittelt markiert.");
        setKey(newUuid());
        dialog.current?.close();
      } else {
        setError(r.error);
        dialog.current?.close();
      }
      router.refresh();
    });
  }

  return (
    <section aria-labelledby={`snap-${kind}`} className="space-y-3 rounded-[var(--radius-card)] bg-sheet px-4 py-4 shadow-[var(--shadow-card)] print:shadow-none" data-period-key={periodKeyFor(kind, period)}>
      <h2 id={`snap-${kind}`} className="text-base font-semibold">
        Meldung festhalten
      </h2>
      <p className="max-w-3xl text-sm text-ink-soft">
        Hier hält die Software nur fest, dass die Werte zur Abgabe übertragen wurden (z. B. an die Kanzlei oder im Portal). Sie übermittelt selbst nichts. Spätere Änderungen an den Buchungen zeigt die Abweichungstabelle.
      </p>

      {hasSnapshot && (
        <ul className="space-y-1 text-sm" aria-label="Festgehaltene Meldungen">
          {snapshots.map((s) => (
            <li key={s.id} data-snapshot={s.id}>
              {`${stamp(s.createdAt)}${s.corrected ? " · Berichtigung" : " · Erstmeldung"} · Formularstand ${s.formVersion === "NONE" ? "ohne Tabelle" : s.formVersion}${s.partial ? " · unvollständig" : ""}`}
            </li>
          ))}
        </ul>
      )}
      {!hasSnapshot && <p className="text-sm text-ink-muted">Noch nicht als übermittelt markiert.</p>}

      {children}

      <form
        className="space-y-2 print:hidden"
        onSubmit={(e) => {
          e.preventDefault();
          dialog.current?.open();
        }}
      >
        <input type="hidden" name="valuesSha256" value={valuesSha256} readOnly />
        {formYear !== null && <input type="hidden" name="formYear" value={String(formYear)} readOnly />}
        <Button type="submit" variant="primary" size="sm" disabled={busy || !enabled || blockText !== null}>
          {label}
        </Button>
        {blockText !== null && (
          <p role="status" className="text-sm text-stamp" data-block>
            {blockText}
          </p>
        )}
        <ErrorBanner message={error ?? undefined} />
        {info && (
          <p role="status" className="text-sm text-ink-soft">
            {info}
          </p>
        )}
      </form>

      <ConfirmDialog
        ref={dialog}
        title={`${what} als übermittelt markieren?`}
        message={
          <div className="space-y-2">
            <p>{`${MARK_CONFIRM_NOTE}.`}</p>
            <p>
              {hasSnapshot && correctionNeeded
                ? "Die Werte weichen von der letzten Meldung ab oder der Stand hat sich geändert; es wird eine Berichtigung festgehalten. Die Meldung kann danach nicht geändert oder gelöscht werden."
                : "Der aktuelle Stand wird unveränderlich festgehalten und kann danach nicht geändert oder gelöscht werden."}
            </p>
          </div>
        }
        confirmLabel="Markieren"
        busy={busy}
        onConfirm={mark}
      />
    </section>
  );
}
