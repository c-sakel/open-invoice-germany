"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { inputCls } from "@/components/forms/fields";
import { numberRequired } from "@/domain/incoming/number-rule";
import type { MergedSuggestion } from "@/domain/incoming/extract/merge";
import { parseDecimalInput } from "@/lib/money";
import { extractionHintText } from "./incoming-ui";
import {
  IBAN_UNCONFIRMED_NOTE,
  MAX_MASK_TAX_ROWS,
  ORIGIN_MARK,
  activeMarks,
  extraSummary,
  ibanConfirmedAfterEdit,
  initialMask,
  type MaskField,
  type MaskInitial,
  type MaskManual,
  type MaskState,
  withoutStaleSplit,
} from "./manual-mask";

export interface ManualMask {
  s: MaskState;
  setS: (next: (cur: MaskState) => MaskState) => void;
  initial: MaskInitial;
  merged: MergedSuggestion | null;
  prefill: boolean;
}

/** Zustand der Erfassungsmaske; der Aufrufer setzt sie bei neuen Daten ueber `key` zurueck. */
export function useManualMask(manual: MaskManual | null, merged: MergedSuggestion | null, prefill: boolean): ManualMask {
  const initial = useMemo(() => initialMask(manual, merged, prefill), [manual, merged, prefill]);
  const [raw, setS] = useState<MaskState>(initial.state);
  return { s: withoutStaleSplit(raw, initial), setS, initial, merged, prefill };
}

/** Warnungen des Auslesens (Summen, mehrere Betraege); leer = nichts zu sagen. */
export function ManualHints({ mask: { merged, prefill } }: { mask: ManualMask }) {
  // „Aus dem Foto gelesen“ steht schon an jedem Feld; hier nur, was wirklich auffaellt.
  const hints = prefill && merged ? merged.hints.filter((h) => h !== "OCR_CHECK") : [];
  const unplausible = prefill && merged !== null && !merged.plausible && !hints.includes("SUM_MISMATCH");
  if (hints.length === 0 && !unplausible) return null;
  return (
    <ul aria-label="Hinweise zum Auslesen" className="col-span-full list-disc space-y-1 rounded-md border border-red-300 bg-red-50 py-2 pr-3 pl-7 text-red-900">
      {hints.map((h) => (
        <li key={h}>{extractionHintText(h)}</li>
      ))}
      {unplausible ? <li>Das Ergebnis ist nicht ganz stimmig. Bitte die Angaben am Beleg prüfen.</li> : null}
    </ul>
  );
}

/** Eingabefelder der Angaben zum Beleg: vier sichtbare, alles Weitere eingeklappt. Erwartet ein zweispaltiges Raster. */
export function ManualFields({ mask, docType }: { mask: ManualMask; docType: string }) {
  const { s, setS, initial, merged } = mask;
  const uid = useId();
  const marks = activeMarks(s, initial);
  const set = <K extends keyof MaskState>(k: K, v: MaskState[K]) => setS((cur) => ({ ...cur, [k]: v }));
  const markId = (f: MaskField) => `${uid}-${f}-mark`;
  const describedBy = (f: MaskField) => (marks[f] ? markId(f) : undefined);
  const mark = (field: MaskField): ReactNode => {
    const origin = marks[field];
    if (!origin) return null;
    const text = field === "iban" && merged?.ibanUnconfirmed ? `${ORIGIN_MARK[origin]} (unbestätigt)` : ORIGIN_MARK[origin];
    return (
      <span id={markId(field)} className="w-fit rounded bg-pen/10 px-1.5 py-0.5 text-xs font-normal text-ink-soft">
        {text}
      </span>
    );
  };
  const needsNumber = numberRequired(docType, parseDecimalInput(s.gross, 2), s.currency.trim());
  const foreign = initial.state.currency !== "EUR";
  const extra = extraSummary(s);
  const ibanOpen = s.iban.trim() !== "" && !s.ibanConfirmed;
  const addRow = () => setS((cur) => (cur.taxes.length >= MAX_MASK_TAX_ROWS ? cur : { ...cur, taxes: [...cur.taxes, { rate: "", net: "", tax: "" }] }));
  const currencyField = (
    <label className="flex flex-col gap-1">
      <span className="font-medium text-ink-soft">Währung</span>
      <input className={`${inputCls} w-full min-w-0`} required={foreign} maxLength={3} value={s.currency} aria-describedby={describedBy("currency")} onChange={(e) => set("currency", e.target.value.toUpperCase())} />
      {mark("currency")}
    </label>
  );

  return (
    <>
      <label className="flex flex-col gap-1 col-span-full">
        <span className="font-medium text-ink-soft">Lieferant</span>
        <input className={`${inputCls} w-full min-w-0`} required maxLength={200} value={s.supplierName} aria-describedby={describedBy("supplierName")} onChange={(e) => set("supplierName", e.target.value)} />
        {mark("supplierName")}
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-medium text-ink-soft">{needsNumber ? "Belegnummer" : "Belegnummer (optional)"}</span>
        <input className={`${inputCls} w-full min-w-0`} required={needsNumber} maxLength={100} value={s.number} aria-describedby={describedBy("number")} onChange={(e) => set("number", e.target.value)} />
        {mark("number")}
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-medium text-ink-soft">Belegdatum</span>
        <input type="date" className={`${inputCls} w-full min-w-0`} required value={s.issueDate} aria-describedby={describedBy("issueDate")} onChange={(e) => set("issueDate", e.target.value)} />
        {mark("issueDate")}
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-medium text-ink-soft">Bruttobetrag</span>
        <input className={`${inputCls} w-full min-w-0`} required inputMode="decimal" value={s.gross} aria-describedby={describedBy("gross")} onChange={(e) => set("gross", e.target.value)} />
        {mark("gross")}
      </label>
      {foreign ? currencyField : null}

      {/* Eingeklappt; was darin steht, nennt die Kurzfassung: Nichts wird ungesehen gespeichert. */}
      <details className="col-span-full">
        <summary className="w-fit cursor-pointer font-medium text-ink-soft hover:text-ink">
          Weitere Angaben (optional)
          {extra ? <span className="block pl-4 text-xs font-normal text-ink-muted [overflow-wrap:anywhere]">{extra}</span> : null}
        </summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {foreign ? null : currencyField}
          <label className="flex flex-col gap-1">
            <span className="font-medium text-ink-soft">Fällig am (optional)</span>
            <input type="date" className={`${inputCls} w-full min-w-0`} value={s.dueDate} aria-describedby={describedBy("dueDate")} onChange={(e) => set("dueDate", e.target.value)} />
            {mark("dueDate")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-ink-soft">USt-IdNr. des Lieferanten (optional)</span>
            <input className={`${inputCls} w-full min-w-0`} maxLength={20} value={s.supplierVatId} aria-describedby={describedBy("supplierVatId")} onChange={(e) => set("supplierVatId", e.target.value)} />
            {mark("supplierVatId")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-ink-soft">Netto (optional)</span>
            <input className={`${inputCls} w-full min-w-0`} inputMode="decimal" value={s.net} aria-describedby={describedBy("net")} onChange={(e) => set("net", e.target.value)} />
            {mark("net")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-ink-soft">Steuer (optional)</span>
            <input className={`${inputCls} w-full min-w-0`} inputMode="decimal" value={s.tax} aria-describedby={describedBy("tax")} onChange={(e) => set("tax", e.target.value)} />
            {mark("tax")}
          </label>
          <fieldset className="min-w-0 space-y-2 col-span-full" aria-describedby={describedBy("taxes")}>
            <legend className="font-medium text-ink-soft">Steuer je Satz (optional, höchstens {MAX_MASK_TAX_ROWS})</legend>
            {mark("taxes")}
            {s.taxes.map((t, i) => (
              <div key={i} className="grid grid-cols-3 items-end gap-2 [&_input]:min-w-0">
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-ink-muted">Satz in %</span>
                  <input className={`${inputCls} w-full min-w-0`} inputMode="decimal" value={t.rate} onChange={(e) => setS((c) => ({ ...c, taxes: c.taxes.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)) }))} />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-ink-muted">Netto</span>
                  <input className={`${inputCls} w-full min-w-0`} inputMode="decimal" value={t.net} onChange={(e) => setS((c) => ({ ...c, taxes: c.taxes.map((x, j) => (j === i ? { ...x, net: e.target.value } : x)) }))} />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-ink-muted">Steuer</span>
                  <input className={`${inputCls} w-full min-w-0`} inputMode="decimal" value={t.tax} onChange={(e) => setS((c) => ({ ...c, taxes: c.taxes.map((x, j) => (j === i ? { ...x, tax: e.target.value } : x)) }))} />
                </label>
                <Button variant="quiet" size="sm" className="col-span-3 justify-self-end" aria-label={`Steuersatz ${i + 1} entfernen`} onClick={() => setS((c) => ({ ...c, taxes: c.taxes.filter((_, j) => j !== i) }))}>
                  Entfernen
                </Button>
              </div>
            ))}
            {s.taxes.length < MAX_MASK_TAX_ROWS ? (
              <Button variant="quiet" onClick={addRow}>
                Steuersatz hinzufügen
              </Button>
            ) : null}
          </fieldset>

          <div className="flex flex-col gap-1 col-span-full">
            <label className="flex flex-col gap-1">
              <span className="font-medium text-ink-soft">IBAN des Lieferanten (optional)</span>
              <input
                className={`${inputCls} w-full min-w-0`}
                maxLength={42}
                autoComplete="off"
                value={s.iban}
                aria-describedby={[describedBy("iban"), ibanOpen ? `${uid}-iban-note` : undefined].filter(Boolean).join(" ") || undefined}
                onChange={(e) => setS((cur) => ({ ...cur, iban: e.target.value, ibanConfirmed: ibanConfirmedAfterEdit(e.target.value, initial) }))}
              />
              {mark("iban")}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={s.ibanConfirmed} disabled={s.iban.trim() === ""} onChange={(e) => set("ibanConfirmed", e.target.checked)} />
              <span>IBAN mit dem Beleg abgeglichen</span>
            </label>
            {ibanOpen ? (
              <p id={`${uid}-iban-note`} role="note" className="text-xs text-ink-muted">
                {IBAN_UNCONFIRMED_NOTE}
              </p>
            ) : null}
          </div>
        </div>
      </details>
    </>
  );
}
