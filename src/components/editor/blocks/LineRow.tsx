"use client";

/**
 * Eine Zeile der Positionen, Inhalt je nach `lineType`. ITEM traegt alle Spalten (Kopf in `LineItemsEditor`),
 * HEADING/TEXT/SUBTOTAL nur Beschreibung (und Betrag der Zwischensumme) wie im PDF.
 *
 * Sichtbar sind Beschreibung, Artikelsuche, Menge, Einheit, Preis, USt und Betrag. Langtext, Artikelnummer, Rabatt und
 * Leistungszeitraum stehen in `LineExtras` ("Mehr Angaben"), das sich mit einem Wert von selbst oeffnet.
 *
 * Betrag und Brutto-Hinweis nutzen `computeLineNet` wie `computeDraftTotals`. `grossDisplay` ist reine Anzeige: das
 * Preisfeld bleibt an `line.price` (netto) gebunden, der Brutto-Wert steht als Hinweis darunter. Ohne Regelbesteuerung
 * (`taxDisabled`) gilt 0 %, auch in der Auswahl, denn einen anderen Satz setzt der gespeicherte Beleg nie an.
 *
 * Lieferscheine kennen weder Rabatt noch Langtext (`deliveryNoteLineInputSchema`); die Felder fehlen dort, statt dass ihr
 * Wert beim Speichern still verworfen wird.
 */
import { type DraftLine, type DraftAction, type LineType } from "@/lib/editor/draft";
import { taxRateOptions } from "@/lib/editor/constants";
import type { EditorMode } from "@/lib/editor/constants";
import { toMilli, toPrice, priceFieldError, centsOrZero, permilleOrZero, fromCents } from "@/lib/editor/parse";
import { computeLineNet } from "@/lib/pricing/line";
import { formatTaxPercent } from "@/lib/tax-rate";
import { inputDenseCls } from "@/components/forms/fields";
import { RichTextField } from "../RichTextField";
import { LineExtras } from "./LineExtras";
import { ProductPicker, type ProductOption } from "../ProductPicker";
import { UnitSelect } from "./UnitSelect";
import { LineRowMenu } from "./LineRowMenu";
import { useEditorCurrencySymbol } from "../currency-context";
import type { MoveKind, ReorderHandleProps } from "./use-pointer-reorder";

/** Hoehe eines Textfelds an den Inhalt anpassen (einzeilig bis zum ersten Umbruch). */
function fitHeight(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

// M4 (Abschluss-Review): kein `export` mehr — kein Importer (nur `LineItemsEditor`
// verwendet die Komponente selbst, der Props-Typ wird nirgends separat referenziert).
interface LineRowProps {
  line: DraftLine;
  mode: EditorMode;
  /** Phase 12c — org-eigene Steuersatz-Liste (`DocumentSettings.taxRates`), von
   *  `DocumentEditor` bis hierher durchgereicht. */
  taxRates: readonly number[];
  /** Fortlaufende ITEM-Position (wie im PDF/`itemPos`, `invoice-pdf.ts` L303) — `null`
   *  fuer HEADING/TEXT/SUBTOTAL-Zeilen (die im PDF ebenfalls nicht mitgezaehlt werden). */
  itemPos: number | null;
  isLast: boolean;
  taxDisabled: boolean;
  /** Steuerschema des Belegs, fuer die Preisanzeige der Produktsuche. */
  taxScheme?: string;
  grossDisplay: boolean;
  products: ProductOption[];
  dispatch: (action: DraftAction) => void;
  subtotalCents: number;
  canRemove: boolean;
  registerDescRef: (key: string, el: HTMLInputElement | HTMLTextAreaElement | null) => void;
  onEnterLast: () => void;
  /** Sortier-Griff (Zeiger + Tastatur, siehe `useReorder`) und Zeilen-Ref fuer die Messung. */
  handleProps: ReorderHandleProps;
  rowRef: (el: HTMLElement | null) => void;
  /** Zeile gehoert zum gerade gezogenen/aufgenommenen Block. */
  dragging: boolean;
  canMove: (kind: MoveKind) => boolean;
  onMove: (kind: MoveKind) => void;
  onRowKeyDown: (e: React.KeyboardEvent) => void;
  onProductCreated?: (p: ProductOption) => void;
  /** Task 3 (Phase 13b) — "+ Produkt auswählen" in `LineItemsEditor`: fokussiert den
   *  bestehenden `ProductPicker` dieser (neu angelegten) Zeile beim Mount, kein zweites
   *  Suchfeld. */
  autoFocusProduct?: boolean;
  /** Phase 18f — Abo-Editor: Abrechnungsart je Position (fest / nach Verbrauch). */
  recurring?: boolean;
}

export function LineRow({
  line,
  mode,
  taxRates,
  itemPos,
  isLast,
  taxDisabled,
  taxScheme,
  grossDisplay,
  products,
  dispatch,
  subtotalCents,
  canRemove,
  registerDescRef,
  onEnterLast,
  handleProps,
  rowRef,
  dragging,
  canMove,
  onMove,
  onRowKeyDown,
  onProductCreated,
  autoFocusProduct,
  recurring = false,
}: LineRowProps) {
  const sym = useEditorCurrencySymbol();
  const allowTypeChange = mode !== "DELIVERY_NOTE";

  function patch(p: Partial<DraftLine>) {
    dispatch({ type: "setLine", key: line.key, patch: p });
  }
  function onDescKeyDown(e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (isLast && e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      onEnterLast();
    }
  }
  // Enter in Menge oder Preis der letzten Zeile, wie im Beschreibungsfeld. Nicht im Abo-Formular: dort sendet Enter ab.
  function onNumberKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (recurring || !isLast || e.key !== "Enter" || e.shiftKey || line.description.trim() === "") return;
    e.preventDefault();
    onEnterLast();
  }
  function onChangeBilling(billing: "FIXED" | "USAGE") {
    if (billing === "USAGE") patch({ billing, quantity: "0", usageUnitLabel: line.usageUnitLabel ?? "" });
    else patch({ billing, quantity: line.quantity.trim() === "0" ? "1" : line.quantity });
  }
  function onChangeType(lineType: LineType) {
    dispatch({ type: "setLine", key: line.key, patch: { lineType } });
  }

  const hideTax = taxScheme === "KLEINUNTERNEHMER";
  const effectiveRate = taxDisabled ? 0 : line.taxRate;
  // Phase 12c — eine bereits gespeicherte Zeile kann einen Satz tragen, der (inzwischen)
  // nicht mehr in der Org-Liste steht (`initialLineToDraftLine` klemmt ihn bewusst NICHT,
  // siehe draft.ts); die Auswahl bleibt dann trotzdem sichtbar/waehlbar, zusaetzlich als
  // "nicht mehr zulässig" markiert, statt sie stillschweigend zu verlieren.
  const baseTaxOptions = taxRateOptions(taxRates);
  const taxOptions = baseTaxOptions.some((o) => o.value === line.taxRate)
    ? baseTaxOptions
    : [...baseTaxOptions, { value: line.taxRate, label: `${formatTaxPercent(line.taxRate)} (nicht mehr zulässig)` }];
  const qtyMilli = toMilli(line.quantity);
  const price = toPrice(line.price);
  const priceCents = price === null ? null : price.cents;
  const priceError = line.lineType === "ITEM" ? priceFieldError(line.price) : null;
  const usage = recurring && line.lineType === "ITEM" && line.billing === "USAGE";
  let amountLabel = "–";
  let grossHint: string | null = null;
  if (line.lineType === "ITEM" && !usage && qtyMilli !== null && priceCents !== null) {
    try {
      const { lineNetCents } = computeLineNet({
        quantityMilli: qtyMilli,
        unitNetPriceCents: priceCents,
        unitNetPriceMilliCents: price?.milliCents ?? null,
        discountPermille: permilleOrZero(line.discountPercent),
        discountCents: centsOrZero(line.discountAmount),
      });
      const displayCents = grossDisplay ? Math.round(lineNetCents * (1 + effectiveRate / 100)) : lineNetCents;
      amountLabel = `${fromCents(displayCents)} ${sym}`;
      if (grossDisplay) grossHint = `≈ ${fromCents(Math.round(priceCents * (1 + effectiveRate / 100)))} ${sym} brutto`;
    } catch {
      amountLabel = "–";
    }
  }

  const reduced = line.lineType !== "ITEM";
  const fieldCls = `${inputDenseCls} min-h-10 w-full min-w-0`;
  // Unter 56rem Containerbreite ist jede Zeile eine Karte, die Zellen tragen ihre Beschriftung per `data-label`: am Handy
  // drei Felder nebeneinander, ab 28rem alle in einer Reihe (nicht im Abo, dort steht die Abrechnung mit in der Menge).
  // Ab `@4xl` klassische Tabellenzeile (table-fixed).
  const cell = "@4xl:table-cell @4xl:py-1.5 @4xl:pr-2 before:mb-0.5 before:block before:text-[0.6875rem] before:text-ink-muted before:content-[attr(data-label)] @4xl:before:hidden";
  const inRow = !recurring;
  const span = (withTax: string, withoutTax: string) => (inRow ? (hideTax ? withoutTax : withTax) : "");
  // Beschreibung bis Betrag.
  const middleColSpan = hideTax ? 5 : 6;

  return (
    <>
      <tr
        ref={rowRef}
        onKeyDown={onRowKeyDown}
        className={`${dragging ? "bg-pen-wash opacity-50 outline outline-2 -outline-offset-2 outline-pen " : ""}grid grid-cols-6 gap-2 border-b border-rule py-3 align-top ${inRow ? "@md:grid-cols-[repeat(24,minmax(0,1fr))]" : ""} @4xl:table-row @4xl:py-0`}
      >
        <td className={`order-1 col-span-5 whitespace-nowrap ${inRow ? "@md:col-span-3" : ""} text-xs text-ink-muted @4xl:table-cell @4xl:py-1.5 @4xl:pr-2`}>
          <button
            type="button"
            {...handleProps}
            title="Ziehen zum Sortieren, oder Leertaste und Pfeiltasten (Alt+Pfeil verschiebt direkt)"
            className="mr-1 inline-flex h-8 w-8 cursor-grab touch-none select-none items-center justify-center rounded text-ink-muted hover:bg-well hover:text-ink-soft [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
          >
            ⠿
          </button>
          {itemPos !== null && <span>{itemPos}</span>}
        </td>

        {reduced ? (
          <td colSpan={middleColSpan} className={`order-3 col-span-6 min-w-0 ${inRow ? "@md:order-2 @md:col-span-19" : ""} @4xl:table-cell @4xl:py-1.5 @4xl:pr-2`}>
            {line.lineType === "TEXT" ? (
              <div className="space-y-2">
                <input
                  ref={(el) => registerDescRef(line.key, el)}
                  className={fieldCls}
                  placeholder="Kurztext"
                  value={line.description}
                  onChange={(e) => patch({ description: e.target.value })}
                  onKeyDown={onDescKeyDown}
                />
                <RichTextField label="Langtext (optional)" value={line.descriptionLong} onChange={(v) => patch({ descriptionLong: v })} rows={3} />
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <input
                  ref={(el) => registerDescRef(line.key, el)}
                  className={`${fieldCls} flex-1`}
                  placeholder={line.lineType === "HEADING" ? "Überschrift" : "Bezeichnung (z. B. Zwischensumme Hosting)"}
                  value={line.description}
                  onChange={(e) => patch({ description: e.target.value })}
                  onKeyDown={onDescKeyDown}
                />
                {line.lineType === "SUBTOTAL" && <span className="tabular whitespace-nowrap text-xs font-medium text-ink-soft">{fromCents(subtotalCents)} {sym}</span>}
              </div>
            )}
          </td>
        ) : (
          <>
            {/* Als Karte loest sich die Zelle auf (`contents`): die weiteren Angaben stehen dann unter Menge und Preis. */}
            <td className="contents @4xl:table-cell @4xl:py-1.5 @4xl:pr-2">
              <div className={`order-3 col-span-6 min-w-0 ${inRow ? "@md:order-2 @md:col-span-19" : ""}`}>
                {/* Titel als mitwachsendes Feld (1 Zeile, umbricht bei langem Titel) statt eines
                    einzeiligen Inputs, der lange Titel abschneidet. Enter fuegt keinen
                    Zeilenumbruch ein (Titel ist einzeilig), sondern nur in der letzten Zeile
                    eine neue Position an (`onDescKeyDown`). */}
                <textarea
                  ref={(el) => {
                    registerDescRef(line.key, el);
                    fitHeight(el);
                  }}
                  rows={1}
                  className={`${fieldCls} block resize-none overflow-hidden py-2.5`}
                  placeholder="Beschreibung"
                  aria-label="Beschreibung"
                  value={line.description}
                  onChange={(e) => {
                    fitHeight(e.target);
                    patch({ description: e.target.value.replace(/\r?\n/g, " ") });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !(isLast && !e.shiftKey)) e.preventDefault();
                    onDescKeyDown(e);
                  }}
                />
                {/* Auch ohne Artikel sichtbar: "+ Neues Produkt" legt den ersten an. */}
                <div className="mt-1">
                  <ProductPicker
                    products={products}
                    taxRates={taxRates}
                    onPick={(p) => dispatch({ type: "applyProduct", key: line.key, product: p })}
                    onCreated={onProductCreated}
                    autoFocus={autoFocusProduct}
                    taxScheme={taxScheme}
                  />
                </div>
              </div>
              <div className={`order-5 col-span-6 min-w-0 ${inRow ? "@md:col-span-24 @md:pl-10 @4xl:pl-0" : ""}`}>
                <LineExtras line={line} mode={mode} dispatch={dispatch} />
              </div>
            </td>
            <td data-label="Menge" className={`order-4 col-span-2 ${span("@md:col-span-4", "@md:col-span-5")} ${cell}`}>
              {recurring && (
                <label className="mb-1 block text-[0.6875rem] text-ink-muted">
                  Abrechnung
                  <select
                    className={`${fieldCls} mt-0.5`}
                    aria-label="Abrechnung"
                    value={usage ? "USAGE" : "FIXED"}
                    onChange={(e) => onChangeBilling(e.target.value === "USAGE" ? "USAGE" : "FIXED")}
                  >
                    <option value="FIXED">fest</option>
                    <option value="USAGE">nach Verbrauch</option>
                  </select>
                </label>
              )}
              {usage ? (
                <div className="space-y-1">
                  <span className="block text-xs font-medium text-ink-soft">nach Verbrauch</span>
                  <input
                    className={fieldCls}
                    aria-label="Einheitentext"
                    placeholder="Einheitentext, z. B. Aufrufe"
                    maxLength={40}
                    value={line.usageUnitLabel ?? ""}
                    onChange={(e) => patch({ usageUnitLabel: e.target.value })}
                  />
                </div>
              ) : (
                <input className={fieldCls} aria-label="Menge" value={line.quantity} onChange={(e) => patch({ quantity: e.target.value })} onKeyDown={onNumberKeyDown} />
              )}
            </td>
            <td data-label="Einheit" className={`order-4 col-span-2 ${span("@md:col-span-5", "@md:col-span-6")} ${cell}`}>
              <UnitSelect value={line.unit} onChange={(v) => patch({ unit: v })} />
            </td>
            <td data-label={hideTax ? "Preis" : grossDisplay ? "Preis (brutto)" : "Preis (netto)"} className={`order-4 col-span-2 ${span("@md:col-span-5", "@md:col-span-6")} ${cell}`}>
              <input
                className={fieldCls}
                aria-label="Preis"
                aria-invalid={priceError ? true : undefined}
                value={line.price}
                onChange={(e) => patch({ price: e.target.value })}
                onKeyDown={onNumberKeyDown}
              />
              {priceError && <div role="alert" className="mt-0.5 text-[0.6875rem] text-stamp">{priceError}</div>}
              {grossHint && <div className="tabular mt-0.5 text-[0.6875rem] text-ink-muted">{grossHint}</div>}
            </td>
            {!hideTax && (
              <td data-label="USt." className={`order-4 col-span-2 ${inRow ? "@md:col-span-4" : ""} ${cell}`}>
                <select
                  className={fieldCls}
                  aria-label="USt-Satz"
                  value={taxDisabled ? 0 : line.taxRateUnset ? "" : line.taxRate}
                  disabled={taxDisabled}
                  onChange={(e) => patch({ taxRate: Number(e.target.value) })}
                >
                  {line.taxRateUnset && !taxDisabled && (
                    <option value="" disabled>
                      ohne
                    </option>
                  )}
                  {taxOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </td>
            )}
            <td data-label="Betrag" className={`order-4 text-right text-sm ${hideTax ? "col-span-6" : "col-span-4"} ${span("@md:col-span-6", "@md:col-span-7")} ${cell}`}>
              <span className="tabular inline-block py-2.5 font-medium">{amountLabel}</span>
            </td>
          </>
        )}

        <td className={`order-2 col-span-1 text-right ${inRow ? "@md:order-3 @md:col-span-2" : ""} @4xl:table-cell @4xl:py-1.5 @4xl:align-top`}>
          <LineRowMenu
            canRemove={canRemove}
            onDuplicate={() => dispatch({ type: "duplicateLine", key: line.key })}
            onRemove={() => dispatch({ type: "removeLine", key: line.key })}
            currentType={allowTypeChange ? line.lineType : undefined}
            onChangeType={allowTypeChange ? onChangeType : undefined}
            canMove={canMove}
            onMove={onMove}
          />
        </td>
      </tr>
    </>
  );
}
