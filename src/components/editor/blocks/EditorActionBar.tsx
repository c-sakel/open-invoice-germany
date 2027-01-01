"use client";

/**
 * Feste Leiste unten im Editor (am Handy ueber der unteren Navigation): Summe und Knoepfe. Welche Aktion wohin gehoert,
 * bestimmt `DocumentEditor`; hier steht nur die Darstellung. Kleinunternehmer sehen einen Betrag ohne netto/brutto.
 */
import type { DraftTotals } from "@/lib/editor/totals";
import { fromCents } from "@/lib/editor/parse";
import { Button } from "@/components/ui/Button";
import { useEditorCurrencySymbol } from "../currency-context";

interface ActionBarAction {
  label: string;
  /** Genauer als die Beschriftung, z. B. "Speichern und festschreiben". */
  title?: string;
  onClick: () => void;
}

export function EditorActionBar({
  totals,
  hideTax,
  saving,
  note,
  save,
  main,
  onPreview,
}: {
  /** Ohne Angabe keine Summe (Lieferschein). */
  totals?: DraftTotals;
  hideTax: boolean;
  saving: boolean;
  /** Kurze Rueckmeldung, z. B. "Entwurf gespeichert." */
  note?: string | null;
  save: ActionBarAction;
  /** Hauptaktion neben dem Speichern; ohne sie ist Speichern der Hauptknopf. */
  main?: ActionBarAction;
  onPreview: () => void;
}) {
  const sym = useEditorCurrencySymbol();
  const amount = (cents: number) => <span className="tabular">{`${fromCents(cents)} ${sym}`}</span>;
  return (
    <div
      data-editor-actions
      className="sticky bottom-[calc(var(--bottom-nav)+0.5rem)] z-20 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[var(--radius-card)] bg-sheet-raised/95 px-4 py-2.5 shadow-float ring-1 ring-rule backdrop-blur-xl max-sm:-mx-2 max-sm:px-3 sm:bottom-[calc(var(--bottom-nav)+1rem)] sm:px-5 sm:py-3"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4 text-sm">
        {totals && !totals.error && (
          <>
            {!hideTax && <span className="text-ink-muted">Netto {amount(totals.netCents)}</span>}
            <span className="text-base font-semibold text-ink">
              {hideTax ? "Gesamtbetrag" : "Brutto"} {amount(totals.grossCents)}
            </span>
          </>
        )}
        {totals?.error && <span className="text-stamp">{totals.error}</span>}
        <span role="status" className="text-ink-muted empty:hidden">
          {note}
        </span>
      </div>
      <Button variant="secondary" className="xl:hidden" onClick={onPreview}>
        Vorschau
      </Button>
      <div className="flex gap-2 max-sm:w-full">
        <Button variant={main ? "secondary" : "primary"} className="max-sm:flex-1" onClick={save.onClick} disabled={saving} title={save.title}>
          {saving ? "Speichern …" : save.label}
        </Button>
        {main && (
          <Button variant="primary" className="max-sm:flex-1" onClick={main.onClick} disabled={saving} title={main.title}>
            {main.label}
          </Button>
        )}
      </div>
    </div>
  );
}
