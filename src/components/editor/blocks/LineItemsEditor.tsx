"use client";

/**
 * Positionen: eine `LineRow` je Eintrag, darunter die Knoepfe zum Hinzufuegen. Ab 56rem Containerbreite eine Tabelle
 * (`table-fixed`), darunter eine Karte je Zeile ohne waagerechtes Rollen; massgeblich ist die Breite des Formulars, nicht
 * des Fensters, weil Seitenleiste und Vorschau sie verengen.
 *
 * `grossDisplay` ist Teil von `DraftState` und reine Anzeige: `price` bleibt immer netto. Lieferscheine kennen keinen
 * `lineType`, deshalb fehlen dort Ueberschrift, Textblock und Zwischensumme.
 *
 * Sortieren: `useReorder` (Zeiger und Tastatur am Griff, Linie als Ziel, Ansage per `aria-live`), Alt+Pfeil auf einer Zeile
 * und die Menueeintraege. Eine Ueberschrift nimmt ihre Unterzeilen mit (`moveBlock`).
 *
 * Enter in Beschreibung, Menge oder Preis der LETZTEN Zeile legt eine neue Position an und setzt den Fokus dorthin. Der
 * Schluessel der neuen Zeile entsteht erst im Reducer, deshalb wartet `pendingFocusRef` auf ihr Erscheinen; "Produkt
 * auswählen" nutzt denselben Weg fuer die Artikelsuche der neuen Zeile (`pendingProductFocusRef`).
 */
import { useEffect, useRef, useState } from "react";
import type { DraftState, DraftAction } from "@/lib/editor/draft";
import { LINE_TYPE_LABEL, type EditorMode } from "@/lib/editor/constants";
import type { DraftTotals } from "@/lib/editor/totals";
import type { ProductOption } from "../ProductPicker";
import { Button } from "@/components/ui/Button";
import { ProblemList, useProblemsOf } from "./EditorSection";
import { LineRow } from "./LineRow";
import { useReorder } from "./use-pointer-reorder";

export function LineItemsEditor({
  draft,
  dispatch,
  products,
  taxRates,
  mode,
  totals,
  onProductCreated,
  recurring = false,
}: {
  draft: DraftState;
  dispatch: (action: DraftAction) => void;
  products: ProductOption[];
  /** Phase 12c — org-eigene Steuersatz-Liste, durchgereicht an `LineRow`. */
  taxRates: readonly number[];
  mode: EditorMode;
  totals: DraftTotals;
  onProductCreated?: (p: ProductOption) => void;
  /** Phase 18f — Abo-Editor: Abrechnungsart je Position. */
  recurring?: boolean;
}) {
  const taxDisabled = draft.taxScheme !== "REGULAR";
  // Kleinunternehmer: ein Preis, keine Steuer (weder Satz noch netto/brutto).
  const hideTax = draft.taxScheme === "KLEINUNTERNEHMER";
  const allowOtherTypes = mode !== "DELIVERY_NOTE";
  const problems = useProblemsOf("lines");

  let itemCounter = 0;
  const itemPositions = draft.lines.map((l) => (l.lineType === "ITEM" ? ++itemCounter : null));

  const reorder = useReorder(draft.lines, dispatch);
  const descRefs = useRef(new Map<string, HTMLInputElement | HTMLTextAreaElement>());
  const pendingFocusRef = useRef(false);
  const prevLen = useRef(draft.lines.length);
  const pendingProductFocusRef = useRef(false);
  const [productFocusKey, setProductFocusKey] = useState<string | null>(null);

  useEffect(() => {
    if (draft.lines.length > prevLen.current) {
      const last = draft.lines[draft.lines.length - 1];
      if (pendingFocusRef.current && last) descRefs.current.get(last.key)?.focus();
      if (pendingProductFocusRef.current && last) setProductFocusKey(last.key);
      pendingFocusRef.current = false;
      pendingProductFocusRef.current = false;
    }
    prevLen.current = draft.lines.length;
  }, [draft.lines]);

  function addLineAfterLast() {
    pendingFocusRef.current = true;
    dispatch({ type: "addLine", lineType: "ITEM" });
  }
  function addLineWithProductFocus() {
    pendingProductFocusRef.current = true;
    dispatch({ type: "addLine", lineType: "ITEM" });
  }
  function onRowKeyDown(e: React.KeyboardEvent, index: number, key: string) {
    if (!e.altKey) return;
    if (e.key === "ArrowUp" && index > 0) {
      e.preventDefault();
      dispatch({ type: "moveLine", key, to: index - 1 });
    } else if (e.key === "ArrowDown" && index < draft.lines.length - 1) {
      e.preventDefault();
      dispatch({ type: "moveLine", key, to: index + 1 });
    }
  }

  return (
    <div className="space-y-3 card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold text-ink">Positionen</h2>
        {!hideTax && (
          <div className="flex items-center gap-2 text-xs text-ink-muted" title="Nur die Anzeige, eingegeben wird immer netto.">
            <span>Preise:</span>
            <div className="inline-flex gap-0.5 rounded-[0.625rem] bg-well p-0.5">
              <button
                type="button"
                aria-pressed={!draft.grossDisplay}
                onClick={() => dispatch({ type: "set", field: "grossDisplay", value: false })}
                className={`rounded-lg px-2.5 py-1 font-semibold transition-colors ${!draft.grossDisplay ? "bg-sheet text-pen shadow-card" : "text-ink-soft hover:text-ink"}`}
              >
                netto
              </button>
              <button
                type="button"
                aria-pressed={draft.grossDisplay}
                onClick={() => dispatch({ type: "set", field: "grossDisplay", value: true })}
                className={`rounded-lg px-2.5 py-1 font-semibold transition-colors ${draft.grossDisplay ? "bg-sheet text-pen shadow-card" : "text-ink-soft hover:text-ink"}`}
              >
                brutto
              </button>
            </div>
          </div>
        )}
      </div>

      <ProblemList texts={problems} />

      <div className="@container">
        <table className="block w-full border-collapse text-sm @4xl:table @4xl:table-fixed">
          <thead className="hidden @4xl:table-header-group">
            <tr className="border-b border-rule text-left text-xs font-medium text-ink-muted">
              <th scope="col" className="w-14 py-1.5 pr-2">Pos.</th>
              <th scope="col" className="py-1.5 pr-2">Beschreibung</th>
              <th scope="col" className="w-20 py-1.5 pr-2">Menge</th>
              <th scope="col" className="w-24 py-1.5 pr-2">Einheit</th>
              <th scope="col" className="w-28 py-1.5 pr-2">{hideTax ? "Preis" : draft.grossDisplay ? "Preis (brutto)" : "Preis (netto)"}</th>
              {!hideTax && <th scope="col" className="w-[4.5rem] py-1.5 pr-2">USt.</th>}
              <th scope="col" className="w-28 py-1.5 pr-2 text-right">Betrag</th>
              <th scope="col" className="w-8 py-1.5" />
            </tr>
          </thead>
          <tbody className="block @4xl:table-row-group">
            {draft.lines.map((line, index) => (
              <LineRow
                key={line.key}
                line={line}
                mode={mode}
                recurring={recurring}
                taxRates={taxRates}
                itemPos={itemPositions[index] ?? null}
                isLast={index === draft.lines.length - 1}
                taxDisabled={taxDisabled}
                taxScheme={draft.taxScheme}
                grossDisplay={draft.grossDisplay && !hideTax}
                products={products}
                dispatch={dispatch}
                subtotalCents={totals.subtotals[index] ?? 0}
                canRemove={draft.lines.length > 1}
                registerDescRef={(key, el) => {
                  if (el) descRefs.current.set(key, el);
                  else descRefs.current.delete(key);
                }}
                onEnterLast={addLineAfterLast}
                handleProps={reorder.handleProps(line.key, index)}
                rowRef={(el) => reorder.registerRow(line.key, el)}
                dragging={reorder.activeKeys?.has(line.key) ?? false}
                canMove={(kind) => reorder.canMove(line.key, kind)}
                onMove={(kind) => reorder.move(line.key, kind)}
                onRowKeyDown={(e) => onRowKeyDown(e, index, line.key)}
                onProductCreated={onProductCreated}
                autoFocusProduct={line.key === productFocusKey}
              />
            ))}
          </tbody>
        </table>
      </div>

      {reorder.indicator && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-40 h-0.5 bg-pen-fill"
          style={{ top: reorder.indicator.top - 1, left: reorder.indicator.left, width: reorder.indicator.width }}
        />
      )}
      <div aria-live="polite" role="status" className="sr-only">
        {reorder.announcement}
      </div>

      <div className="flex flex-wrap items-center gap-x-1 gap-y-2">
        <Button variant="secondary" className="mr-1" onClick={addLineAfterLast}>
          + Position hinzufügen
        </Button>
        {products.length > 0 && (
          <Button variant="quiet" size="sm" onClick={addLineWithProductFocus}>
            + Produkt auswählen
          </Button>
        )}
        {allowOtherTypes &&
          (["HEADING", "TEXT", "SUBTOTAL"] as const).map((lineType) => (
            <Button key={lineType} variant="quiet" size="sm" onClick={() => dispatch({ type: "addLine", lineType })}>
              + {LINE_TYPE_LABEL[lineType]}
            </Button>
          ))}
      </div>
    </div>
  );
}
