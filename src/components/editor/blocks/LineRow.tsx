"use client";

/**
 * Eine Zeile der Positionstabelle (Phase 11c, Task 5) — `<tr>` je `DraftLine`, Inhalt
 * abhaengig von `lineType`. ITEM traegt die vollen Spalten (siehe `LineItemsEditor`s
 * Tabellenkopf); HEADING/TEXT/SUBTOTAL kollabieren die mittleren Spalten
 * (Beschreibung…Betrag) auf EINE `<td colSpan={middleColSpan}>` (sieben, bzw. sechs
 * ohne Rabatt-Spalte bei DELIVERY_NOTE, siehe unten) — "reduzierte Zeile" laut Brief,
 * spiegelt `renderInvoicePdf`s Behandlung dieser Zeilentypen (`src/lib/pdf/
 * invoice-pdf.ts` L276-303: HEADING/TEXT/SUBTOTAL haben kein Menge/Preis/USt, nur
 * `description`/`descriptionLong`).
 *
 * Betrag-Zelle (ITEM, berechnet/readonly) und der Brutto-Hinweis unter dem Preisfeld
 * nutzen `computeLineNet` direkt (dieselbe Funktion wie `computeDraftTotals`,
 * `@/lib/pricing/line`) — NICHT die Aggregatwerte aus `DraftTotals` (die liefert nur
 * Summen je Steuersatz, keine Einzelzeilenbetraege). `grossDisplay` ist reine Anzeige:
 * die Betrag-Zelle (readonly, daher gefahrlos umschaltbar) zeigt Netto * (1 + Satz) im
 * Brutto-Modus, das Preisfeld selbst bleibt IMMER an `line.price`
 * (netto) gebunden — nur ein grauer Hinweistext daneben zeigt den Brutto-Aequivalent.
 * `effectiveRate` faellt im INVOICE-Modus bei `taxDisabled` (Steuerschema != REGULAR)
 * auf 0 zurueck, wie `toInvoicePayload`/`computeDraftTotals` es beim Speichern/Rechnen
 * ohnehin tun — sonst wuerde die Anzeige einen Steuersatz einrechnen, den der
 * gespeicherte Beleg nie ansetzt. Aus demselben Grund zeigt das USt-`<select>` bei
 * `taxDisabled` selbst 0 % an statt des (dann irrelevanten) `line.taxRate` (Task-5-
 * Fix, Minor) — sonst wuerde die deaktivierte Anzeige einen Satz behaupten, den der
 * gespeicherte Beleg nie ansetzt.
 *
 * `showDiscount` (Task-5-Fix 2): DELIVERY_NOTE kennt serverseitig kein Rabattfeld
 * (`deliveryNoteLineInputSchema`, `toDeliveryNotePayload` in `draft.ts` sendet keinen
 * Rabatt) — die Rabatt-Spalte/-Zelle wird deshalb bei DELIVERY_NOTE gar nicht erst
 * gerendert (statt eines interaktiven Felds, dessen Wert beim Speichern still
 * verworfen wuerde), reduzierte Zeilen kollabieren dann auf `colSpan={6}` statt `{7}`.
 *
 * Langtext (`descriptionLong`) und Artikelnummer stehen bei jeder ITEM-Zeile direkt unter
 * dem Titel (kompaktes, mitwachsendes Feld, kein Ein-/Ausblenden mehr). Bei DELIVERY_NOTE
 * entfaellt nur der Langtext: `deliveryNoteLineInputSchema` kennt kein `descriptionLong`,
 * ein Eintrag wuerde beim Speichern still verworfen (M1, Abschluss-Review).
 */
import { type DraftLine, type DraftAction, type LineType } from "@/lib/editor/draft";
import { taxRateOptions } from "@/lib/editor/constants";
import type { EditorMode } from "@/lib/editor/constants";
import { toMilli, toPrice, priceFieldError, centsOrZero, permilleOrZero, fromCents } from "@/lib/editor/parse";
import { computeLineNet } from "@/lib/pricing/line";
import { formatTaxPercent } from "@/lib/tax-rate";
import { inputDenseCls } from "@/components/forms/fields";
import { RichTextField } from "../RichTextField";
import { ProductPicker, type ProductOption } from "../ProductPicker";
import { UnitSelect } from "./UnitSelect";
import { LineRowMenu } from "./LineRowMenu";
import { LineDiscountField } from "./LineDiscountField";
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
  const showDiscount = mode !== "DELIVERY_NOTE";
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
  const fieldCls = `${inputDenseCls} w-full min-w-0`;
  // Schmale Container (< 56rem): jede Zeile ist eine Karte im 6-Spalten-Raster, die Zellen
  // tragen ihr Label per `data-label`. Ab `@4xl` klassische Tabellenzeile (table-fixed).
  const cell = "@4xl:table-cell @4xl:py-1.5 @4xl:pr-2 before:mb-0.5 before:block before:text-[11px] before:text-ink-muted before:content-[attr(data-label)] @4xl:before:hidden";
  // Beschreibung…Betrag (ohne Rabatt bei DELIVERY_NOTE, siehe Modulkommentar).
  const middleColSpan = showDiscount ? 7 : 6;

  return (
    <>
      <tr
        ref={rowRef}
        onKeyDown={onRowKeyDown}
        className={`${dragging ? "bg-pen-wash opacity-50 outline outline-2 -outline-offset-2 outline-pen " : ""}grid grid-cols-6 gap-x-2 gap-y-2 border-b border-rule py-3 align-top @4xl:table-row @4xl:py-0`}
      >
        <td className="order-1 col-span-5 text-xs text-ink-muted @4xl:table-cell @4xl:py-1.5 @4xl:pr-2">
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
          <td colSpan={middleColSpan} className="order-3 col-span-6 @4xl:table-cell @4xl:py-1.5 @4xl:pr-2">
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
                {line.lineType === "SUBTOTAL" && <span className="whitespace-nowrap text-xs font-medium text-ink-soft">{fromCents(subtotalCents)} {sym}</span>}
              </div>
            )}
          </td>
        ) : (
          <>
            <td className="order-3 col-span-6 @4xl:table-cell @4xl:py-1.5 @4xl:pr-2">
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
                className={`${fieldCls} block resize-none overflow-hidden`}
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
              {mode !== "DELIVERY_NOTE" && (
                <div className="mt-1">
                  <RichTextField
                    compact
                    label="Langtext (optional)"
                    placeholder="Langtext (optional)"
                    value={line.descriptionLong}
                    onChange={(v) => patch({ descriptionLong: v })}
                    rows={2}
                  />
                </div>
              )}
              <input
                className={`${fieldCls} mt-1 text-xs`}
                aria-label="Artikelnummer"
                placeholder="Artikelnummer (optional)"
                value={line.articleNumber}
                onChange={(e) => patch({ articleNumber: e.target.value })}
              />
              {mode === "INVOICE" && (line.servicePeriodStart || line.servicePeriodEnd) && (
                <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-ink-muted">
                  Leistungszeitraum
                  <input type="date" aria-label="Leistungszeitraum von" className={inputDenseCls} value={line.servicePeriodStart ?? ""} onChange={(e) => patch({ servicePeriodStart: e.target.value })} />
                  bis
                  <input type="date" aria-label="Leistungszeitraum bis" className={inputDenseCls} value={line.servicePeriodEnd ?? ""} onChange={(e) => patch({ servicePeriodEnd: e.target.value })} />
                </div>
              )}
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
            </td>
            <td data-label="Menge" className={`order-3 col-span-2 ${cell}`}>
              {recurring && (
                <label className="mb-1 block text-[11px] text-ink-muted">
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
                <input className={fieldCls} aria-label="Menge" value={line.quantity} onChange={(e) => patch({ quantity: e.target.value })} />
              )}
            </td>
            <td data-label="Einheit" className={`order-3 col-span-2 ${cell}`}>
              <UnitSelect value={line.unit} onChange={(v) => patch({ unit: v })} />
            </td>
            <td data-label={hideTax ? "Preis" : grossDisplay ? "Preis (brutto)" : "Preis (netto)"} className={`order-3 col-span-2 ${cell}`}>
              <input
                className={fieldCls}
                aria-label="Preis"
                aria-invalid={priceError ? true : undefined}
                value={line.price}
                onChange={(e) => patch({ price: e.target.value })}
              />
              {priceError && <div role="alert" className="mt-0.5 text-[11px] text-red-700">{priceError}</div>}
              {grossHint && <div className="mt-0.5 text-[11px] text-ink-muted">{grossHint}</div>}
            </td>
            {!hideTax && (
              <td data-label="USt." className={`order-3 col-span-2 ${cell}`}>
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
            {showDiscount && (
              <td data-label="Rabatt" className={`order-3 col-span-2 ${cell}`}>
                <LineDiscountField line={line} dispatch={dispatch} />
              </td>
            )}
            <td data-label="Betrag" className={`order-3 col-span-2 tabular-nums @4xl:text-right ${cell}`}>
              {amountLabel}
            </td>
          </>
        )}

        <td className="order-2 col-span-1 text-right @4xl:table-cell @4xl:py-1.5 @4xl:align-top">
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
