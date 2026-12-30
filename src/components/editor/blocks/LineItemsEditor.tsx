"use client";

/**
 * Positionstabelle (Phase 11c, Task 5): Tabellenkopf Pos. | Beschreibung | Menge |
 * Einheit | Preis | USt. | Rabatt | Betrag | ⋯, eine `LineRow` je `draft.lines`-
 * Eintrag, darunter die Add-Links. Echte `<table>` statt Grid-`<div>`s (Brief verlangt
 * eine Kopfzeile mit festen Spalten). Ab 56rem Containerbreite `table-fixed` (die
 * Beschreibung nimmt den Rest), darunter Kartenlayout je Zeile (siehe `LineRow`)
 * — kein waagerechtes Scrollen mehr, Dropdowns werden per Portal gerendert.
 *
 * `grossDisplay` ist Teil von `DraftState` (nicht lokaler Komponentenzustand) —
 * ueberlebt so z. B. ein `replace` durch `TakeOverPrompt` und bleibt beim Umschalten
 * zwischen Bloecken erhalten. Reine Anzeige (siehe `LineRow`): `price` bleibt immer
 * netto, nur die berechnete Betrag-Spalte und ein Hinweistext neben dem Preisfeld
 * zeigen den Brutto-Wert.
 *
 * DELIVERY_NOTE kennt serverseitig keinen `lineType` (`toDeliveryNotePayload`,
 * `draft.ts`, filtert ausschliesslich ITEM-Zeilen) — die Add-Links "+ Überschrift"/
 * "+ Textblock"/"+ Zwischensumme" erscheinen deshalb NUR bei INVOICE/DOCUMENT
 * (Lastenheft 59: keine Buttons ohne Backend-Wirkung). Aus demselben Grund fehlt die
 * Rabatt-Spalte bei DELIVERY_NOTE komplett (Task-5-Fix 2, `deliveryNoteLineInputSchema`
 * kennt keinen Rabatt) — siehe `LineRow`s Modulkommentar (`showDiscount`).
 *
 * `totals` kommt als Prop von `DocumentEditor` (`useMemo`, Task-5-Fix Minor) statt
 * hier ein zweites Mal ueber `computeDraftTotals(draft)` berechnet zu werden — beide
 * Aufrufer haetten sonst bei jedem Tastendruck dieselbe (nicht ganz billige) Berechnung
 * doppelt ausgefuehrt.
 *
 * Sortieren: `useReorder` (use-pointer-reorder.ts) — Zeiger (Maus/Touch) und Tastatur am Griff,
 * Ablage-Indikator (2-px-Linie), `aria-live`-Ansage; Ergebnis ist `moveBlock` (Ueberschrift
 * nimmt ihre Unterzeilen mit). Zusaetzlich Alt+↑/↓ auf einer Zeile (`onRowKeyDown`,
 * bubbelt von jedem fokussierten Feld der Zeile zum `<tr>` hoch) und die Menueeintraege.
 *
 * "Enter" im Beschreibungs-/Bezeichnungsfeld der LETZTEN Zeile legt eine neue
 * ITEM-Zeile an und fokussiert deren Beschreibungsfeld: `descRefs` haelt eine
 * Ref-Map je `line.key`, `pendingFocusRef` markiert "eine Enter-Zeile wurde gerade
 * angefordert" und ein Effekt auf `draft.lines.length` fokussiert die dann neue letzte
 * Zeile, sobald sie tatsaechlich existiert (der neue `key` wird erst im Reducer per
 * `crypto.randomUUID()` erzeugt, ist also vor dem Dispatch nicht bekannt).
 *
 * Task 3 (Phase 13b): "+ Produkt auswählen" (nur sichtbar, wenn `products.length > 0`)
 * nutzt denselben "neue-Zeile-kam-an"-Effekt ueber ein zweites Flag
 * (`pendingProductFocusRef`/`productFocusKey`) — statt des Beschreibungsfelds wird hier
 * der `ProductPicker` der neuen Zeile fokussiert (`LineRow`s `autoFocusProduct`-Prop,
 * kein zweites Suchfeld). Das Kontrollkaestchen "Brutto anzeigen" ist einem
 * Segmentumschalter ("Preise: netto/brutto", `aria-pressed`) gewichen — dieselbe
 * `grossDisplay`-Aktion, nur andere Bedienung (Ruling Task 3).
 */
import { useEffect, useRef, useState } from "react";
import type { DraftState, DraftAction } from "@/lib/editor/draft";
import type { EditorMode } from "@/lib/editor/constants";
import type { DraftTotals } from "@/lib/editor/totals";
import type { ProductOption } from "../ProductPicker";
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
  const showDiscount = mode !== "DELIVERY_NOTE";

  let itemCounter = 0;
  const itemPositions = draft.lines.map((l) => (l.lineType === "ITEM" ? ++itemCounter : null));

  const reorder = useReorder(draft.lines, dispatch);
  const descRefs = useRef(new Map<string, HTMLInputElement | HTMLTextAreaElement>());
  const pendingFocusRef = useRef(false);
  const prevLen = useRef(draft.lines.length);
  // Task 3 — "+ Produkt auswählen": derselbe "eine neue Zeile kam gerade hinzu"-Effekt
  // wie oben (`pendingFocusRef`/`prevLen`), nur mit einem eigenen Flag, weil hier NICHT
  // das Beschreibungsfeld, sondern der `ProductPicker` der neuen Zeile fokussiert werden
  // soll. `productFocusKey` haelt den `key` der zuletzt so angelegten Zeile — `LineRow`
  // bekommt darueber eine einmalige `autoFocusProduct`-Prop (Fokus passiert nur beim
  // Mount der Zeile, ein spaeteres Beibehalten des States loest daher keinen erneuten
  // Fokus aus).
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
    <div className="space-y-3 rounded-[var(--radius-card)] border border-rule bg-sheet p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold text-ink">Positionen</h2>
        {/* Task 3 (Ruling): Kontrollkaestchen "Brutto anzeigen" ersetzt durch einen
            Segmentumschalter — gleiche Aktion (`grossDisplay`, reine Anzeige, Preisfeld
            bleibt immer netto), nur andere Bedienung. */}
        {!hideTax && (
          <div className="flex items-center gap-2 text-xs text-ink-muted" title="Reine Anzeige — die Eingabe bleibt immer netto.">
            <span>Preise:</span>
            <div className="inline-flex overflow-hidden rounded-md border border-rule-strong">
              <button
                type="button"
                aria-pressed={!draft.grossDisplay}
                onClick={() => dispatch({ type: "set", field: "grossDisplay", value: false })}
                className={`px-2 py-1 ${!draft.grossDisplay ? "bg-pen text-on-accent" : "bg-sheet text-ink-soft hover:bg-paper"}`}
              >
                netto
              </button>
              <button
                type="button"
                aria-pressed={draft.grossDisplay}
                onClick={() => dispatch({ type: "set", field: "grossDisplay", value: true })}
                className={`border-l border-rule-strong px-2 py-1 ${draft.grossDisplay ? "bg-pen text-on-accent" : "bg-sheet text-ink-soft hover:bg-paper"}`}
              >
                brutto
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Container-Query statt Viewport-Breite: die Seitenleiste verengt den Editor, das
          Umschalten Karte/Tabelle haengt an der tatsaechlich verfuegbaren Breite. */}
      <div className="@container">
        <table className="block w-full border-collapse text-sm @4xl:table @4xl:table-fixed">
          <thead className="hidden @4xl:table-header-group">
            <tr className="border-b border-rule text-left text-xs font-medium text-ink-muted">
              <th scope="col" className="w-12 py-1.5 pr-2">Pos.</th>
              <th scope="col" className="py-1.5 pr-2">Beschreibung</th>
              <th scope="col" className="w-20 py-1.5 pr-2">Menge</th>
              <th scope="col" className="w-24 py-1.5 pr-2">Einheit</th>
              <th scope="col" className="w-28 py-1.5 pr-2">{hideTax ? "Preis" : draft.grossDisplay ? "Preis (brutto)" : "Preis (netto)"}</th>
              {!hideTax && <th scope="col" className="w-[4.5rem] py-1.5 pr-2">USt.</th>}
              {showDiscount && (
                <th scope="col" className="w-28 py-1.5 pr-2">Rabatt</th>
              )}
              <th scope="col" className="w-24 py-1.5 pr-2 text-right">Betrag</th>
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
          className="pointer-events-none fixed z-40 h-0.5 bg-pen"
          style={{ top: reorder.indicator.top - 1, left: reorder.indicator.left, width: reorder.indicator.width }}
        />
      )}
      <div aria-live="polite" role="status" className="sr-only">
        {reorder.announcement}
      </div>

      <div className="flex flex-wrap gap-3 text-sm font-medium text-pen">
        <button type="button" onClick={() => dispatch({ type: "addLine", lineType: "ITEM" })} className="hover:underline">
          + Position
        </button>
        {products.length > 0 && (
          <button type="button" onClick={addLineWithProductFocus} className="hover:underline">
            + Produkt auswählen
          </button>
        )}
        {allowOtherTypes && (
          <>
            <button type="button" onClick={() => dispatch({ type: "addLine", lineType: "HEADING" })} className="hover:underline">
              + Überschrift
            </button>
            <button type="button" onClick={() => dispatch({ type: "addLine", lineType: "TEXT" })} className="hover:underline">
              + Textblock
            </button>
            <button type="button" onClick={() => dispatch({ type: "addLine", lineType: "SUBTOTAL" })} className="hover:underline">
              + Zwischensumme
            </button>
          </>
        )}
      </div>
    </div>
  );
}
