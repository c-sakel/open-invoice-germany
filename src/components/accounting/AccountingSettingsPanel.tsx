"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  changeBookkeepingStartAction,
  confirmFiscalYearCompleteAction,
  createYearLikeLastAction,
  runBackfillAction,
  setAccountingEnabledAction,
  setTaxationAction,
} from "@/app/actions/accounting";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { berlinYear } from "@/lib/berlin-time";
import type { AccountingViewDto, BackfillDto } from "./accounting-actions-core";
import {
  ACCOUNTING_DISCLAIMER,
  COMPLETENESS_LABEL,
  CREDITOR_MODE_LABEL,
  ENABLE_LOCKED_TEXT,
  TAXATION_LABEL,
  VAT_PERIOD_LABEL,
  dayLabel,
} from "./accounting-ui";

const BLOCK_TEXT: Readonly<Record<string, string>> = {
  NOT_SET_UP: "Die Buchhaltung ist noch nicht eingerichtet.",
  ENABLE_LOCKED: ENABLE_LOCKED_TEXT,
};

/** Status nach der Einrichtung: Schalter, Geschäftsjahre, Bestandsaufbau. */
export function AccountingSettingsPanel({ initial }: { initial: AccountingViewDto }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [view, setView] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [backfill, setBackfill] = useState<BackfillDto | null>(null);
  const [taxationEdit, setTaxationEdit] = useState<{ year: number; value: "SOLL" | "IST" } | null>(null);
  const [reasons, setReasons] = useState<Record<number, string>>({});

  const [newStart, setNewStart] = useState<string | null>(null);

  function run(fn: () => Promise<void>) {
    setError(null);
    setInfo(null);
    start(async () => {
      await fn();
      router.refresh();
    });
  }

  function toggle(on: boolean) {
    run(async () => {
      const r = await setAccountingEnabledAction({ on });
      if (!r.ok) return setError(r.error);
      setView(r.data);
      setInfo(on ? "Die Buchhaltung ist eingeschaltet. Vorhandene Rechnungen und Zahlungen bucht „Bestand aufbauen“ weiter unten nach." : "Die Buchhaltung ist ausgeschaltet. Das Journal bleibt unverändert.");
    });
  }

  function saveStart() {
    if (!newStart) return setError("Bitte einen Tag für den Beginn wählen.");
    run(async () => {
      const r = await changeBookkeepingStartAction({ bookkeepingStart: newStart });
      if (!r.ok) return setError(r.error);
      setView(r.data);
      setNewStart(null);
      setInfo(`Die Buchführung beginnt jetzt am ${dayLabel(newStart)}.`);
    });
  }

  function addYear(year: number) {
    run(async () => {
      const r = await createYearLikeLastAction({ year });
      if (!r.ok) return setError(r.error);
      setView(r.data);
      setInfo(`Geschäftsjahr ${year} ist angelegt.`);
    });
  }

  function saveTaxation() {
    if (taxationEdit === null) return;
    const { year, value } = taxationEdit;
    run(async () => {
      const r = await setTaxationAction({ year, taxation: value });
      if (!r.ok) return setError(r.error);
      setView(r.data);
      setTaxationEdit(null);
      setInfo(`Für ${year} gilt jetzt: ${TAXATION_LABEL[value]}.`);
    });
  }

  function confirmYear(year: number) {
    run(async () => {
      const r = await confirmFiscalYearCompleteAction({ year, reason: reasons[year] ?? "" });
      if (!r.ok) return setError(r.error);
      setView(r.data);
      setInfo(`Jahr ${year} als vollständig bestätigt.`);
    });
  }

  function buildStock() {
    run(async () => {
      const r = await runBackfillAction({});
      if (!r.ok) return setError(r.error);
      setBackfill(r.data);
    });
  }

  const nextYear = view.suggestion.year;
  const maxYear = berlinYear(new Date()) + 1;
  const first = view.firstBookingDay;
  const startFixed = first !== null && view.bookkeepingStart !== null && first <= view.bookkeepingStart;
  const blockText = view.canEnableReason ? (BLOCK_TEXT[view.canEnableReason] ?? null) : null;

  return (
    <div className="space-y-4">
      <p className="max-w-3xl rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm text-ink-soft">{ACCOUNTING_DISCLAIMER}</p>
      <ErrorBanner message={error ?? undefined} />
      {info && <p className="rounded-md bg-well px-3 py-2 text-sm text-ink-soft" role="status">{info}</p>}

      <Card title="Status">
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[14rem_1fr]">
          <dt className="text-ink-muted">Kontenrahmen</dt>
          <dd>{view.chart ?? "–"}</dd>
          <dt className="text-ink-muted">Buchführungsbeginn</dt>
          <dd className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {view.bookkeepingStart ? dayLabel(view.bookkeepingStart) : "–"}
            {newStart === null && !startFixed && (
              <Button variant="quiet" size="sm" disabled={pending} onClick={() => setNewStart(view.bookkeepingStart ?? "")}>
                Ändern
              </Button>
            )}
          </dd>
          {newStart !== null && (
            <dd className="space-y-2 rounded-md bg-well px-3 py-3 sm:col-span-2">
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-ink-muted">Neuer Buchführungsbeginn</span>
                  <input className={inputCls} type="date" value={newStart} min={first === null ? undefined : (view.bookkeepingStart ?? undefined)} max={first ?? undefined} onChange={(e) => setNewStart(e.target.value)} />
                </label>
                <Button variant="primary" disabled={pending} onClick={saveStart}>
                  Speichern
                </Button>
                <Button variant="secondary" disabled={pending} onClick={() => setNewStart(null)}>
                  Abbrechen
                </Button>
              </div>
              <p className="text-xs text-ink-muted">Nimm den ersten Tag, ab dem alle Rechnungen in diesem Tool stehen. Liegt er nicht am 1. Januar, gilt das Jahr als unvollständig.{" "}
                {first === null ? "Nach der ersten Buchung lässt er sich nur noch nach hinten verschieben." : `Weil schon gebucht ist, geht es nur noch nach hinten, höchstens bis zur ersten Buchung am ${dayLabel(first)}.`}
              </p>
            </dd>
          )}
          <dt className="text-ink-muted">Voranmeldung</dt>
          <dd>
            {VAT_PERIOD_LABEL[view.vatPeriod]}
            {view.permanentExtension ? ", mit Dauerfrist" : ""}
          </dd>
          <dt className="text-ink-muted">Kreditoren</dt>
          <dd>{CREDITOR_MODE_LABEL[view.creditorMode]}</dd>
          <dt className="text-ink-muted">Buchungsaufgaben</dt>
          <dd>
            {view.tasks.PENDING} offen, {view.tasks.BLOCKED} blockiert, {view.tasks.POSTED} gebucht, {view.tasks.SKIPPED} übergangen
          </dd>
          {view.missingAccountCount > 0 && (
            <>
              <dt className="text-ink-muted">Fehlende Konten</dt>
              <dd className="text-stamp">{view.missingAccountCount} Pflichtkonto/-konten fehlen; betroffene Vorgänge werden blockiert.</dd>
            </>
          )}
        </dl>
      </Card>

      <Card title="Buchhaltung aktiv">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              role="switch"
              className="h-4 w-4"
              checked={view.enabled}
              disabled={pending || (!view.enabled && !view.canEnable)}
              onChange={(e) => toggle(e.target.checked)}
            />
            <span className="font-medium">{view.enabled ? "Eingeschaltet" : "Ausgeschaltet"}</span>
          </label>
          {!view.enabled && blockText && <span className="text-ink-muted">{blockText}</span>}
        </div>
        <p className="mt-2 text-xs text-ink-muted">Eingeschaltet entstehen Buchungsaufgaben beim Festschreiben und Zahlen. Ausschalten ist jederzeit möglich. Die DATEV-Kontenzuordnung musst du nur für den DATEV-Export bestätigen.</p>
      </Card>

      <Card title="Geschäftsjahre">
        <ul className="divide-y divide-rule text-sm">
          {view.years.map((y) => (
            <li key={y.year} className="space-y-2 py-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="font-semibold">{y.year}</span>
                <span>{TAXATION_LABEL[y.taxation]}</span>
                <span className={y.completeness === "PARTIAL" ? "text-stamp" : "text-ink-muted"}>{COMPLETENESS_LABEL[y.completeness]}</span>
                {!y.taxationLocked && taxationEdit?.year !== y.year && (
                  <Button variant="quiet" size="sm" disabled={pending} aria-label={`Versteuerung ${y.year} ändern`} onClick={() => setTaxationEdit({ year: y.year, value: y.taxation })}>
                    Ändern
                  </Button>
                )}
              </div>
              {taxationEdit?.year === y.year && (
                <div className="space-y-2 rounded-md bg-well px-3 py-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-ink-muted">Versteuerung {y.year}</span>
                      <select className={inputCls} value={taxationEdit.value} onChange={(e) => setTaxationEdit({ year: y.year, value: e.target.value === "IST" ? "IST" : "SOLL" })}>
                        <option value="SOLL">{TAXATION_LABEL.SOLL}</option>
                        <option value="IST">{TAXATION_LABEL.IST}</option>
                      </select>
                    </label>
                    <Button variant="primary" disabled={pending} onClick={saveTaxation}>
                      Speichern
                    </Button>
                    <Button variant="secondary" disabled={pending} onClick={() => setTaxationEdit(null)}>
                      Abbrechen
                    </Button>
                  </div>
                  <p className="text-xs text-ink-muted">Das geht nur, solange für {y.year} noch nichts gebucht ist. Die Ist-Versteuerung musst du beim Finanzamt beantragen.</p>
                </div>
              )}
              {y.completeness === "PARTIAL" && (
                <div className="flex flex-wrap items-end gap-2">
                  <label className="flex min-w-64 flex-1 flex-col gap-1">
                    <span className="text-xs text-ink-muted">Begründung zur Vollständigkeit (mindestens 10 Zeichen)</span>
                    <input className={inputCls} value={reasons[y.year] ?? ""} maxLength={500} onChange={(e) => setReasons({ ...reasons, [y.year]: e.target.value })} />
                  </label>
                  <Button variant="secondary" size="sm" disabled={pending} onClick={() => confirmYear(y.year)}>
                    Als vollständig bestätigen
                  </Button>
                </div>
              )}
              {y.completeness === "COMPLETE" && y.completenessReason && <p className="text-xs text-ink-muted">Bestätigt: {y.completenessReason}</p>}
            </li>
          ))}
        </ul>
        {nextYear !== null && nextYear <= maxYear && (
          <div className="mt-3 space-y-2 text-sm">
            <Button variant="secondary" disabled={pending} onClick={() => addYear(nextYear)}>
              {nextYear} anlegen, alles wie {nextYear - 1}
            </Button>
          </div>
        )}
        <p className="mt-3 text-xs text-ink-muted">Das neue Jahr entsteht im Dezember von selbst, mit den Einstellungen des Vorjahrs.</p>
      </Card>

      <Card title="Bestand aufbauen">
        <p className="text-sm text-ink-soft">
          Legt für alle festgeschriebenen Rechnungen und Zahlungen ab dem Buchführungsbeginn die Buchungsaufgaben an und bucht sie. Wiederholbar: bereits Gebuchtes wird nie doppelt gebucht.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button variant="primary" disabled={pending || !view.enabled} onClick={buildStock}>
            {pending ? "Läuft…" : "Bestand aufbauen"}
          </Button>
          {!view.enabled && <span className="text-sm text-ink-muted">Erst die Buchhaltung einschalten.</span>}
        </div>
        {backfill && (
          <p className="mt-3 text-sm" role="status">
            {backfill.enqueued} Aufgaben angelegt, {backfill.posted} gebucht, {backfill.blocked} blockiert, {backfill.skipped} übergangen.
            {backfill.remaining > 0 ? ` Noch ${backfill.remaining} offen: bitte erneut ausführen.` : " Nichts mehr offen."}
          </p>
        )}
      </Card>
    </div>
  );
}
