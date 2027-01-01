"use client";

import { useState, useTransition } from "react";
import { sendAdvisorReportsAction } from "@/app/actions/advisor-report";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { advisorMailText } from "@/domain/accounting/report/advisor/mail-text";
import { REPORT_FILE_LABEL, SENDABLE_KINDS, type SendableKind } from "@/domain/accounting/report/files/kinds";
import { reportFileHref } from "./result-ui";

export interface SendFileView {
  kind: SendableKind;
  /** „BWA, Dezember 2026“. */
  label: string;
  query: { year: number; period?: string; asOf?: string };
}

interface Props {
  company: string;
  to: string;
  year: number;
  period: string;
  /** Alle möglichen Dateien des Zeitraums; die Auswahl geschieht hier. */
  files: readonly SendFileView[];
  /** Auswertungen, die es für den Zeitraum nicht gibt, mit Grund. */
  missing: readonly { kind: SendableKind; reason: string }[];
  preselected: readonly SendableKind[];
  includeCsv: boolean;
  /** Mailversand eingerichtet. */
  ready: boolean;
}

/** Vorschau und Versand: Dateien ansehen und abwählen, Betreff und Text ändern, erst dann senden. */
export function AdvisorSendForm({ company, to, year, period, files, missing, preselected, includeCsv, ready }: Props) {
  const [busy, start] = useTransition();
  const [kinds, setKinds] = useState<readonly SendableKind[]>(preselected);
  const [csv, setCsv] = useState(includeCsv);
  // null: unverändert, folgt Auswahl und Zeitraum.
  const [ownSubject, setOwnSubject] = useState<string | null>(null);
  const [ownText, setOwnText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const chosen = files.filter((f) => kinds.includes(f.kind));
  const preset = advisorMailText(company, chosen, period, year);
  const subject = ownSubject ?? preset.subject;
  const text = ownText ?? preset.text;
  const count = chosen.length * (csv ? 2 : 1);

  function send(): void {
    setError(null);
    setDone(null);
    start(async () => {
      try {
        const r = await sendAdvisorReportsAction({ kinds: SENDABLE_KINDS.filter((k) => chosen.some((f) => f.kind === k)), year, period, includeCsv: csv, subject, text });
        if (r.ok) setDone(r.message ?? "Gesendet.");
        else setError(r.error ?? "Senden fehlgeschlagen.");
      } catch {
        setError("Die Anfrage ist fehlgeschlagen. Sieh unten nach, ob die E-Mail schon hinausging, bevor du es noch einmal versuchst.");
      }
    });
  }

  return (
    <div className="space-y-5">
      <fieldset>
        <legend className="mb-1 text-sm font-medium text-ink-soft">Diese Auswertungen gehen mit</legend>
        <ul className="divide-y divide-rule">
          {SENDABLE_KINDS.map((k) => {
            const own = files.filter((f) => f.kind === k);
            const reason = missing.find((m) => m.kind === k)?.reason ?? null;
            return (
              <li key={k} className="flex flex-wrap items-center justify-between gap-x-4 py-1.5" data-kind={k}>
                <label className={`flex min-h-9 min-w-0 items-center gap-2.5 text-sm ${reason === null ? "text-ink" : "text-ink-muted"}`}>
                  <input type="checkbox" disabled={reason !== null} checked={reason === null && kinds.includes(k)} onChange={(e) => setKinds((prev) => SENDABLE_KINDS.filter((x) => (x === k ? e.target.checked : prev.includes(x))))} className="h-5 w-5 shrink-0" />
                  <span className="min-w-0">
                    {REPORT_FILE_LABEL[k]}
                    {reason === null ? null : <span className="block text-[0.8125rem]">{reason}</span>}
                  </span>
                </label>
                {own.length === 0 ? null : (
                  <span className="flex flex-wrap gap-x-4 pl-7.5 text-[0.8125rem] sm:pl-0">
                    {own.map((f) => (
                      <a key={f.label} href={reportFileHref(f.kind, "pdf", f.query)} target="_blank" rel="noopener" aria-label={`${f.label} als PDF ansehen`} className="inline-flex min-h-8 items-center font-medium text-pen hover:underline">
                        {own.length === 1 ? "PDF ansehen" : f.label.slice(f.label.lastIndexOf(",") + 2)}
                      </a>
                    ))}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        <label className="mt-2 flex min-h-9 items-center gap-2.5 text-sm text-ink">
          <input type="checkbox" checked={csv} onChange={(e) => setCsv(e.target.checked)} className="h-5 w-5 shrink-0" />
          Zu jedem PDF auch eine CSV-Datei mitschicken
        </label>
      </fieldset>
      <dl className="flex gap-2 text-sm">
        <dt className="font-medium text-ink-soft">An</dt>
        <dd className="text-ink [overflow-wrap:anywhere]">{to}</dd>
      </dl>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">Betreff</span>
        <input value={subject} onChange={(e) => setOwnSubject(e.target.value)} maxLength={200} className={inputCls} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">Text</span>
        <textarea value={text} onChange={(e) => setOwnText(e.target.value)} maxLength={5000} rows={12} className={inputCls} />
      </label>
      {error === null ? null : <ErrorBanner message={error} />}
      {done === null ? null : <p role="status" className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm font-medium text-ledger">{done}</p>}
      <Button variant="primary" onClick={send} disabled={busy || !ready || chosen.length === 0}>
        {busy ? "Sendet …" : chosen.length === 0 ? "Wähle mindestens eine Auswertung" : `Jetzt senden (${count} ${count === 1 ? "Datei" : "Dateien"})`}
      </Button>
    </div>
  );
}
