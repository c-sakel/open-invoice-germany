"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { saveAdvisorSettingsAction } from "@/app/actions/advisor-report";
import { dayLabel } from "@/components/accounting/accounting-ui";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { REPORT_FILE_LABEL, SENDABLE_KINDS, type SendableKind } from "@/domain/accounting/report/files/kinds";
import { MONTH_NAMES } from "./report-ui";

export interface AdvisorSettingsView {
  email: string | null;
  kinds: SendableKind[];
  includeCsv: boolean;
  autoEnabled: boolean;
  autoDay: number;
  /** Nächster automatischer Versand (`period` als `JJJJ-MM`); null bei ausgeschalteter Automatik. */
  next: { day: string; period: string } | null;
}

const monthText = (key: string): string => `${MONTH_NAMES[Number(key.slice(5)) - 1] ?? ""} ${key.slice(0, 4)}`;

/** Adresse der Steuerberatung, übliche Auswahl und die monatliche Automatik (Standard: aus). */
export function AdvisorSettingsForm({ initial }: { initial: AdvisorSettingsView }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [email, setEmail] = useState(initial.email ?? "");
  const [kinds, setKinds] = useState<readonly SendableKind[]>(initial.kinds);
  const [includeCsv, setIncludeCsv] = useState(initial.includeCsv);
  const [auto, setAuto] = useState(initial.autoEnabled);
  const [day, setDay] = useState(String(initial.autoDay));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function submit(e: FormEvent): void {
    e.preventDefault();
    setError(null);
    setSaved(false);
    start(async () => {
      try {
        const r = await saveAdvisorSettingsAction({ email, kinds: [...kinds], includeCsv, autoEnabled: auto, autoDay: Number(day) });
        if (!r.ok) return setError(r.error ?? "Speichern fehlgeschlagen.");
        setSaved(true);
        router.refresh();
      } catch {
        setError("Die Anfrage ist fehlgeschlagen. Bitte versuche es noch einmal.");
      }
    });
  }

  const check = "flex min-h-9 items-center gap-2.5 text-sm text-ink";
  return (
    <form onSubmit={submit} className="max-w-2xl space-y-4" noValidate>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">E-Mail-Adresse der Steuerberatung</span>
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} autoComplete="off" placeholder="kanzlei@example.com" className={inputCls} />
      </label>
      <fieldset>
        <legend className="mb-1 text-sm font-medium text-ink-soft">Das geht üblicherweise mit</legend>
        <div className="grid sm:grid-cols-2">
          {SENDABLE_KINDS.map((k) => (
            <label key={k} className={check}>
              <input type="checkbox" checked={kinds.includes(k)} onChange={(e) => setKinds((prev) => SENDABLE_KINDS.filter((x) => (x === k ? e.target.checked : prev.includes(x))))} className="h-5 w-5 shrink-0" />
              {REPORT_FILE_LABEL[k]}
            </label>
          ))}
        </div>
      </fieldset>
      <label className={check}>
        <input type="checkbox" checked={includeCsv} onChange={(e) => setIncludeCsv(e.target.checked)} className="h-5 w-5 shrink-0" />
        Zu jedem PDF auch eine CSV-Datei mitschicken
      </label>
      <div className="space-y-2 rounded-[var(--radius-card)] bg-well px-4 py-3">
        <label className={check}>
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="h-5 w-5 shrink-0" />
          Jeden Monat automatisch senden
        </label>
        {auto ? (
          <label className="flex flex-wrap items-center gap-2 text-sm text-ink">
            Am
            <input type="number" inputMode="numeric" min={1} max={28} value={day} onChange={(e) => setDay(e.target.value)} aria-label="Tag im Monat, 1 bis 28" className={`w-20 ${inputCls}`} />
            . des Monats gehen die Zahlen des Vormonats hinaus.
          </label>
        ) : (
          <p className="text-[0.8125rem] text-ink-muted">Ausgeschaltet: Es geht nur etwas hinaus, wenn du selbst auf Senden drückst.</p>
        )}
        {auto && initial.autoEnabled && initial.next !== null ? (
          <p className="text-[0.8125rem] text-ink-muted">Nächste Sendung: {monthText(initial.next.period)} am {dayLabel(initial.next.day)}.</p>
        ) : null}
      </div>
      {error === null ? null : <ErrorBanner message={error} />}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={busy}>{busy ? "Speichert …" : "Speichern"}</Button>
        {saved && !busy ? <span role="status" className="text-sm text-ledger">Gespeichert.</span> : null}
      </div>
    </form>
  );
}
