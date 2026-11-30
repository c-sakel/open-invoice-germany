"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { completeAccountingSetupAction, previewAccountingSetupAction } from "@/app/actions/accounting";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type { AccountingSetupPreview } from "@/domain/accounting/setup";
import type { AccountingChart } from "@/schemas/accounting";
import {
  ACCOUNTING_DISCLAIMER,
  CREDITOR_MODE_LABEL,
  TAXATION_LABEL,
  VAT_PERIOD_LABEL,
  buildSetupInput,
  datevKey,
  optKey,
  startIsJanuaryFirst,
  sysKey,
  yearsFromStart,
  type WizardState,
} from "./accounting-ui";

const STEPS = ["Kontenrahmen", "Beginn und Geschäftsjahre", "Umsatzsteuer", "Pflichtkonten", "Anfangsbestände", "Zusammenfassung"] as const;

interface Props {
  /** Kontenrahmen aus den DATEV-Einstellungen; gesetzt = wird übernommen. */
  datevChart: AccountingChart | null;
  currentYear: number;
  today: string;
}

/** Einrichtungsassistent in sechs Schritten; die Einrichtung selbst läuft erst im letzten Schritt. */
export function SetupWizard({ datevChart, currentYear, today }: Props) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<AccountingSetupPreview | null>(null);
  const [state, setState] = useState<WizardState>({
    chart: datevChart ?? "SKR03",
    start: `${currentYear}-01-01`,
    years: {},
    vatPeriod: "QUARTER",
    permanentExtension: false,
    creditorMode: "COLLECTIVE",
    accounts: {},
    openings: [{ account: "", side: "D", amount: "" }],
  });

  const years = yearsFromStart(state.start, currentYear);
  const partialFirst = !startIsJanuaryFirst(state.start);
  const gaps = preview?.gaps ?? { system: [], optional: [], datev: [], numberTaken: [] };

  function patch(p: Partial<WizardState>) {
    setState((s) => ({ ...s, ...p }));
  }
  function setAccount(key: string, field: "number" | "name", value: string) {
    setState((s) => ({ ...s, accounts: { ...s.accounts, [key]: { number: s.accounts[key]?.number ?? "", name: s.accounts[key]?.name ?? "", [field]: value } } }));
  }

  /** Eingabe ohne Konten prüfen: ergibt die Lückenliste für Schritt 4. */
  function loadGaps() {
    const built = buildSetupInput(state, { system: [], optional: [], datev: [] }, currentYear);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    setError(null);
    start(async () => {
      const r = await previewAccountingSetupAction(built.input);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setPreview(r.data);
      // Bezeichnung der Systemkonten vorbelegen, Nummer nennt der Bediener (es wird nie geraten).
      setState((s) => {
        const accounts = { ...s.accounts };
        for (const g of [...r.data.gaps.system, ...r.data.gaps.optional]) {
          const k = r.data.gaps.system.includes(g) ? sysKey(g.systemKey) : optKey(g.systemKey);
          if (!accounts[k]) accounts[k] = { number: "", name: g.name };
        }
        for (const g of r.data.gaps.datev) if (!accounts[datevKey(g.number)]) accounts[datevKey(g.number)] = { number: String(g.number), name: "" };
        return { ...s, accounts };
      });
      setStep(3);
    });
  }

  function next() {
    setError(null);
    if (step === 1) {
      if (years.length === 0) return setError("Der Buchführungsbeginn darf nicht nach dem laufenden Jahr liegen.");
      for (const y of years) if (!state.years[y] || state.years[y].taxation === "") return setError(`Bitte die Versteuerung für ${y} wählen.`);
    }
    if (step === 2) return loadGaps();
    if (step === 3) {
      const built = buildSetupInput(state, gaps, currentYear);
      if (!built.ok) return setError(built.error);
    }
    setStep(step + 1);
  }

  function submit() {
    const built = buildSetupInput(state, gaps, currentYear);
    if (!built.ok) return setError(built.error);
    setError(null);
    start(async () => {
      const r = await completeAccountingSetupAction(built.input);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      router.refresh();
    });
  }

  const built = step === 5 ? buildSetupInput(state, gaps, currentYear) : null;

  return (
    <div className="space-y-4">
      <p className="max-w-3xl rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm text-ink-soft">{ACCOUNTING_DISCLAIMER}</p>
      <ol className="flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Schritte der Einrichtung">
        {STEPS.map((s, i) => (
          <li key={s} aria-current={i === step ? "step" : undefined} className={i === step ? "font-semibold text-pen" : "text-ink-muted"}>
            {i + 1}. {s}
          </li>
        ))}
      </ol>
      <ErrorBanner message={error ?? undefined} />

      <Card title={`${step + 1}. ${STEPS[step]}`}>
        {step === 0 && (
          <div className="space-y-3 text-sm">
            <label className="flex max-w-xs flex-col gap-1">
              <span className="font-medium text-ink-soft">Kontenrahmen</span>
              <select className={inputCls} value={state.chart} disabled={datevChart !== null} onChange={(e) => patch({ chart: e.target.value === "SKR04" ? "SKR04" : "SKR03" })}>
                <option value="SKR03">SKR03</option>
                <option value="SKR04">SKR04</option>
              </select>
            </label>
            <p className="text-ink-muted">
              {datevChart !== null
                ? `Der Kontenrahmen ${datevChart} wird aus den DATEV-Einstellungen übernommen und lässt sich dort ändern.`
                : "Ohne DATEV-Einstellung wählen Sie den Rahmen hier; er wird als DATEV-Vorlage übernommen. Nach der ersten Buchung ist er gesperrt."}
            </p>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4 text-sm">
            <label className="flex max-w-xs flex-col gap-1">
              <span className="font-medium text-ink-soft">Buchführungsbeginn</span>
              <input className={inputCls} type="date" max={today} value={state.start} onChange={(e) => patch({ start: e.target.value })} />
            </label>
            {partialFirst && <p className="text-ink-muted">Beginnt die Buchführung nicht am 1. Januar, ist das erste Jahr unvollständig. Das wird so eingetragen.</p>}
            <div className="space-y-2">
              {years.map((y, i) => {
                const e = state.years[y] ?? { taxation: "", completeness: "COMPLETE" };
                const forcedPartial = i === 0 && partialFirst;
                return (
                  <div key={y} className="grid gap-2 sm:grid-cols-[5rem_1fr_12rem] sm:items-end">
                    <span className="font-semibold">{y}</span>
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-ink-muted">Versteuerung</span>
                      <select
                        className={inputCls}
                        value={e.taxation}
                        onChange={(ev) => patch({ years: { ...state.years, [y]: { ...e, taxation: ev.target.value === "IST" ? "IST" : ev.target.value === "SOLL" ? "SOLL" : "" } } })}
                      >
                        <option value="">Bitte wählen</option>
                        <option value="SOLL">{TAXATION_LABEL.SOLL}</option>
                        <option value="IST">{TAXATION_LABEL.IST}</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-ink-muted">Vollständigkeit</span>
                      <select
                        className={inputCls}
                        value={forcedPartial ? "PARTIAL" : e.completeness}
                        disabled={forcedPartial}
                        onChange={(ev) => patch({ years: { ...state.years, [y]: { ...e, completeness: ev.target.value === "PARTIAL" ? "PARTIAL" : "COMPLETE" } } })}
                      >
                        <option value="COMPLETE">vollständig</option>
                        <option value="PARTIAL">unvollständig</option>
                      </select>
                    </label>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="grid max-w-xl gap-3 text-sm">
            <label className="flex flex-col gap-1">
              <span className="font-medium text-ink-soft">Zeitraum der Umsatzsteuer-Voranmeldung</span>
              <select className={inputCls} value={state.vatPeriod} onChange={(e) => patch({ vatPeriod: e.target.value === "MONTH" ? "MONTH" : e.target.value === "NONE" ? "NONE" : "QUARTER" })}>
                {(Object.keys(VAT_PERIOD_LABEL) as (keyof typeof VAT_PERIOD_LABEL)[]).map((k) => (
                  <option key={k} value={k}>
                    {VAT_PERIOD_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1 h-4 w-4" checked={state.permanentExtension} onChange={(e) => patch({ permanentExtension: e.target.checked })} />
              <span className="font-medium text-ink-soft">Dauerfristverlängerung gewährt</span>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-medium text-ink-soft">Kreditoren</span>
              <select className={inputCls} value={state.creditorMode} onChange={(e) => patch({ creditorMode: e.target.value === "PERSONAL" ? "PERSONAL" : "COLLECTIVE" })}>
                {(Object.keys(CREDITOR_MODE_LABEL) as (keyof typeof CREDITOR_MODE_LABEL)[]).map((k) => (
                  <option key={k} value={k}>
                    {CREDITOR_MODE_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {step === 3 && preview && (
          <div className="space-y-4 text-sm">
            {preview.chartMismatch && <ErrorBanner message={`Der Kontenrahmen stimmt nicht mit den DATEV-Einstellungen (${preview.datevChart ?? "–"}) überein. Bitte in Schritt 1 angleichen.`} />}
            {preview.hints.includes("MAPPING_UNCONFIRMED") && (
              <p className="rounded-md bg-well px-3 py-2 text-ink-soft">Die DATEV-Kontenzuordnung ist noch nicht bestätigt. Das ist für die Einrichtung unkritisch, wird aber zum Einschalten gebraucht.</p>
            )}
            {gaps.numberTaken.length > 0 && (
              <p className="rounded-md bg-stamp/10 px-3 py-2 text-stamp">
                Diese Nummern sind schon belegt, bitte andere wählen: {gaps.numberTaken.map((n) => `${n.number} (${n.systemKey})`).join(", ")}.
              </p>
            )}
            {gaps.system.length === 0 && gaps.datev.length === 0 && <p className="text-ink-soft">Alle Pflichtkonten sind vorhanden oder kommen aus der Vorlage. Hier ist nichts einzugeben.</p>}
            {gaps.system.length > 0 && (
              <fieldset className="space-y-2">
                <legend className="font-medium text-ink-soft">Pflichtkonten ohne Nummer im Rahmen (Nummer und Name nennen)</legend>
                {gaps.system.map((g) => (
                  <AccountRow key={g.systemKey} label={g.name} entry={state.accounts[sysKey(g.systemKey)]} onChange={(f, v) => setAccount(sysKey(g.systemKey), f, v)} />
                ))}
              </fieldset>
            )}
            {gaps.datev.length > 0 && (
              <fieldset className="space-y-2">
                <legend className="font-medium text-ink-soft">Konten aus der DATEV-Zuordnung, die im Rahmen fehlen (Name nennen)</legend>
                {gaps.datev.map((g) => (
                  <AccountRow key={g.number} label={`Konto ${g.number}`} numberFixed entry={state.accounts[datevKey(g.number)]} onChange={(f, v) => setAccount(datevKey(g.number), f, v)} />
                ))}
              </fieldset>
            )}
            {gaps.optional.length > 0 && (
              <fieldset className="space-y-2">
                <legend className="font-medium text-ink-soft">Optional (nur bei Bedarf; Vorgänge ohne Konto werden später blockiert)</legend>
                {gaps.optional.map((g) => (
                  <AccountRow key={g.systemKey} label={g.name} entry={state.accounts[optKey(g.systemKey)]} onChange={(f, v) => setAccount(optKey(g.systemKey), f, v)} />
                ))}
              </fieldset>
            )}
          </div>
        )}

        {step === 4 && (
          <div className="space-y-3 text-sm">
            <p className="text-ink-soft">Anfangsbestände der Geldkonten zum Beginn (Bank, Kasse). Leer lassen, wenn es keine gibt. Eine Eröffnung wird einmal gebucht und später nur per Gegenbuchung korrigiert.</p>
            {state.openings.map((row, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[8rem_8rem_1fr_auto] sm:items-end">
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-ink-muted">Konto (Nummer)</span>
                  <input className={inputCls} inputMode="numeric" value={row.account} onChange={(e) => patch({ openings: state.openings.map((r, j) => (j === i ? { ...r, account: e.target.value } : r)) })} />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-ink-muted">Seite</span>
                  <select className={inputCls} value={row.side} onChange={(e) => patch({ openings: state.openings.map((r, j) => (j === i ? { ...r, side: e.target.value === "C" ? "C" : "D" } : r)) })}>
                    <option value="D">Soll</option>
                    <option value="C">Haben</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-ink-muted">Betrag in EUR</span>
                  <input className={inputCls} inputMode="decimal" value={row.amount} onChange={(e) => patch({ openings: state.openings.map((r, j) => (j === i ? { ...r, amount: e.target.value } : r)) })} />
                </label>
                <Button variant="quiet" size="sm" onClick={() => patch({ openings: state.openings.filter((_, j) => j !== i) })} aria-label="Zeile entfernen">
                  Entfernen
                </Button>
              </div>
            ))}
            {state.openings.length < 20 && (
              <Button variant="secondary" size="sm" onClick={() => patch({ openings: [...state.openings, { account: "", side: "D", amount: "" }] })}>
                Zeile hinzufügen
              </Button>
            )}
          </div>
        )}

        {step === 5 && (
          <div className="space-y-3 text-sm">
            {built && !built.ok && <ErrorBanner message={built.error} />}
            {built?.ok && (
              <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[14rem_1fr]">
                <dt className="text-ink-muted">Kontenrahmen</dt>
                <dd>{built.input.chart}</dd>
                <dt className="text-ink-muted">Buchführungsbeginn</dt>
                <dd>{built.input.bookkeepingStart.split("-").reverse().join(".")}</dd>
                <dt className="text-ink-muted">Geschäftsjahre</dt>
                <dd>{built.input.years.map((y) => `${y.year}: ${y.taxation === "IST" ? "Ist" : "Soll"}${y.completeness === "PARTIAL" ? ", unvollständig" : ""}`).join("; ")}</dd>
                <dt className="text-ink-muted">Voranmeldung</dt>
                <dd>
                  {VAT_PERIOD_LABEL[built.input.vatPeriod]}
                  {built.input.permanentExtension ? ", mit Dauerfrist" : ""}
                </dd>
                <dt className="text-ink-muted">Kreditoren</dt>
                <dd>{CREDITOR_MODE_LABEL[built.input.creditorMode]}</dd>
                <dt className="text-ink-muted">Neue Konten</dt>
                <dd>{built.input.missingAccounts.length === 0 ? "keine eigenen" : built.input.missingAccounts.map((a) => `${a.number} ${a.name}`).join("; ")}</dd>
                <dt className="text-ink-muted">Anfangsbestände</dt>
                <dd>{built.input.openingBalances.length === 0 ? "keine" : `${built.input.openingBalances.length} Zeile(n)`}</dd>
              </dl>
            )}
            <p className="text-ink-muted">Kontenrahmen und Beginn sind nach der ersten Buchung gesperrt. Das Einschalten der Buchhaltung ist ein eigener Schritt danach.</p>
          </div>
        )}
      </Card>

      <div className="flex gap-2">
        {step > 0 && (
          <Button variant="secondary" disabled={pending} onClick={() => setStep(step - 1)}>
            Zurück
          </Button>
        )}
        {step < 5 ? (
          <Button variant="primary" disabled={pending} onClick={next}>
            {pending ? "Prüfe…" : "Weiter"}
          </Button>
        ) : (
          <Button variant="primary" disabled={pending || !built?.ok || preview?.chartMismatch === true} onClick={submit}>
            {pending ? "Richte ein…" : "Einrichten"}
          </Button>
        )}
      </div>
    </div>
  );
}

function AccountRow({
  label,
  entry,
  numberFixed,
  onChange,
}: {
  label: string;
  entry: { number: string; name: string } | undefined;
  numberFixed?: boolean;
  onChange: (field: "number" | "name", value: string) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-[1fr_8rem_1fr] sm:items-end">
      <span className="font-medium">{label}</span>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-ink-muted">Nummer</span>
        <input className={inputCls} inputMode="numeric" value={entry?.number ?? ""} disabled={numberFixed} onChange={(e) => onChange("number", e.target.value)} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-ink-muted">Name</span>
        <input className={inputCls} maxLength={60} value={entry?.name ?? ""} onChange={(e) => onChange("name", e.target.value)} />
      </label>
    </div>
  );
}
