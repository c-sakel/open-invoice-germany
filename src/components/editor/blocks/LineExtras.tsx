"use client";

/**
 * "Mehr Angaben" einer Position: Beschreibung in mehreren Zeilen (Langtext), Artikelnummer, Rabatt, Leistungszeitraum.
 * Der Titel nennt, was gesetzt ist. Mit Langtext, Rabatt oder Zeitraum klappt es von selbst auf, z. B. wenn ein
 * ausgewaehlter Artikel seine Beschreibung mitbringt.
 */
import { useState } from "react";
import type { DraftAction, DraftLine } from "@/lib/editor/draft";
import type { EditorMode } from "@/lib/editor/constants";
import { centsOrZero, fromCents, fromPermille, permilleOrZero, toCents, toPermille } from "@/lib/editor/parse";
import { inputDenseCls } from "@/components/forms/fields";
import { RichTextField } from "../RichTextField";
import { useEditorCurrencySymbol } from "../currency-context";
import { LineDiscountField } from "./LineDiscountField";

/** Kurztext der gesetzten Angaben; `changed`: Die Angabe steht im Beleg und soll sichtbar sein. */
export function lineExtrasInfo(line: DraftLine, mode: EditorMode, symbol: string): { value: string; changed: boolean } {
  const withPrice = mode !== "DELIVERY_NOTE";
  const permille = withPrice ? permilleOrZero(line.discountPercent) : 0;
  const cents = withPrice ? centsOrZero(line.discountAmount) : 0;
  const discount = [permille > 0 && `${fromPermille(permille)} %`, cents > 0 && `${fromCents(cents)} ${symbol}`].filter(Boolean).join(" und ");
  // Eine nicht lesbare Eingabe wird beim Speichern gemeldet und muss dann zu sehen sein.
  const unreadable = withPrice && ((line.discountPercent.trim() !== "" && toPermille(line.discountPercent) === null) || (line.discountAmount.trim() !== "" && toCents(line.discountAmount) === null));
  const period = mode === "INVOICE" && Boolean(line.servicePeriodStart || line.servicePeriodEnd);
  const longText = withPrice && line.descriptionLong.trim() !== "";
  return {
    value: [longText && "Langtext", discount && `Rabatt ${discount}`, period && "Leistungszeitraum", line.articleNumber.trim() && `Art.-Nr. ${line.articleNumber.trim()}`].filter(Boolean).join(", "),
    changed: longText || discount !== "" || unreadable || period,
  };
}

export function LineExtras({ line, mode, dispatch }: { line: DraftLine; mode: EditorMode; dispatch: (action: DraftAction) => void }) {
  const info = lineExtrasInfo(line, mode, useEditorCurrencySymbol());
  const [open, setOpen] = useState(info.changed);
  const [seenChanged, setSeenChanged] = useState(info.changed);
  if (info.changed !== seenChanged) {
    setSeenChanged(info.changed);
    if (info.changed) setOpen(true);
  }
  const patch = (p: Partial<DraftLine>) => dispatch({ type: "setLine", key: line.key, patch: p });

  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="group/extras text-sm">
      <summary className="inline-flex min-h-8 max-w-full cursor-pointer select-none list-none items-center gap-1.5 text-[0.8125rem] text-ink-muted hover:text-ink [&::-webkit-details-marker]:hidden">
        <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 transition-transform group-open/extras:rotate-180">
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="shrink-0">Mehr Angaben</span>
        {info.value && <span className="tabular truncate text-ink-soft">{info.value}</span>}
      </summary>
      <div className="@container space-y-2 pb-1 pt-1">
        {mode !== "DELIVERY_NOTE" && (
          <RichTextField
            compact
            label="Langtext (optional)"
            placeholder="Langtext (optional)"
            value={line.descriptionLong}
            onChange={(v) => patch({ descriptionLong: v })}
            rows={2}
          />
        )}
        <div className="grid grid-cols-2 gap-2">
          <label className="min-w-0 text-[0.6875rem] text-ink-muted">
            Artikelnummer
            <input className={`${inputDenseCls} mt-0.5 w-full min-w-0`} value={line.articleNumber} onChange={(e) => patch({ articleNumber: e.target.value })} />
          </label>
          {mode !== "DELIVERY_NOTE" && (
            <div className="min-w-0 text-[0.6875rem] text-ink-muted">
              Rabatt
              <div className="mt-0.5">
                <LineDiscountField line={line} dispatch={dispatch} />
              </div>
            </div>
          )}
        </div>
        {mode === "INVOICE" && (line.servicePeriodStart || line.servicePeriodEnd) && (
          <div className="flex flex-wrap items-center gap-1 text-[0.6875rem] text-ink-muted">
            Leistungszeitraum
            <input type="date" aria-label="Leistungszeitraum von" className={inputDenseCls} value={line.servicePeriodStart ?? ""} onChange={(e) => patch({ servicePeriodStart: e.target.value })} />
            bis
            <input type="date" aria-label="Leistungszeitraum bis" className={inputDenseCls} value={line.servicePeriodEnd ?? ""} onChange={(e) => patch({ servicePeriodEnd: e.target.value })} />
          </div>
        )}
      </div>
    </details>
  );
}
