"use client";

/**
 * Belegdaten in zugeklappten Abschnitten (`EditorSection`): Rechnungs- und Leistungsdatum, Zahlungsart, Steuer/Waehrung/
 * Sprache. `part` waehlt einen Teil aus, weil die Daten beim Kunden stehen und der Rest unter "Weitere Angaben"; ohne
 * Angabe erscheinen alle. Zahlungsziel (`PaymentTermField`) und die Termine von Angebot und Lieferschein
 * (`DocumentDatesFields`) sind immer sichtbar und stehen neben dem Kunden.
 *
 * "Leistungsdatum entspricht dem Rechnungsdatum": Das Nachziehen sitzt im Reducer (`draftReducer`, Aktion "set").
 */
import { berlinDateKey } from "@/lib/berlin-time";
import { draftLacksDeliveryInfo, type DraftState, type DraftAction } from "@/lib/editor/draft";
import type { EditorMode } from "@/lib/editor/constants";
import { CARD_CODES, TAX_SCHEME_LABEL } from "@/lib/editor/sections";
import { EditorField } from "../EditorField";
import { inputCls } from "@/components/forms/fields";
import { currencyOptions } from "@/lib/currencies";
import { useEditorCurrency } from "../currency-context";
import { CARD_NETWORK_SUGGESTIONS } from "@/lib/payment-card";
import { draftIssueDeadline, deDateKey } from "@/lib/editor/checks";
import { FxPreview } from "@/components/fx/FxPreview";
import { EditorSection, sectionGridCls } from "./EditorSection";

export interface PaymentMethodOption {
  id: string;
  name: string;
  paymentTermsDays?: number | null;
  /** UNTDID 4461 (BT-81) der Methode; steuert Karten-/Lastschrift-Felder (Phase 18e). */
  untdidCode?: string | null;
}

interface MetaBlockProps {
  mode: EditorMode;
  isEdit: boolean;
  draft: DraftState;
  dispatch: (action: DraftAction) => void;
  paymentMethods?: PaymentMethodOption[];
  /** USt des Belegs in Belegwaehrung (Live-Summen), Grundlage der "USt in EUR"-Vorschau. */
  taxCents?: number;
  part?: "dates" | "payment" | "tax";
}

export function MetaBlock({ part, ...props }: MetaBlockProps) {
  const invoice = props.mode === "INVOICE";
  return (
    <>
      {invoice && (!part || part === "dates") && <DatesSections {...props} />}
      {invoice && (!part || part === "payment") && <PaymentSection {...props} />}
      {(!part || part === "tax") && <TaxSection {...props} />}
    </>
  );
}

function DatesSections({ draft, dispatch }: MetaBlockProps) {
  const today = berlinDateKey(new Date());
  // Leeres Rechnungsdatum heisst "heute", wie beim Speichern (`prepareDraftInvoice`).
  const issueRef = draft.issueDate || today;
  const deadline = draftIssueDeadline(draft, today);
  return (
    <>
      <EditorSection id="issueDate" draft={draft}>
        <EditorField label="Rechnungsdatum" hint="leer = heute">
          {(id) => (
            <input
              id={id}
              type="date"
              className={inputCls}
              value={draft.issueDate}
              onChange={(e) => dispatch({ type: "set", field: "issueDate", value: e.target.value })}
            />
          )}
        </EditorField>
      </EditorSection>

      <EditorSection id="delivery" draft={draft}>
        <div className={sectionGridCls}>
          <EditorField label="Leistungsdatum">
            {(id) => (
              <div className="space-y-1.5">
                <input
                  id={id}
                  type="date"
                  className={inputCls}
                  value={draft.deliveryDate}
                  disabled={draft.deliveryDateFollowsIssue}
                  onChange={(e) => dispatch({ type: "set", field: "deliveryDate", value: e.target.value })}
                />
                <label className="flex items-center gap-2 text-xs text-ink-muted">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 rounded border-rule-strong"
                    checked={draft.deliveryDateFollowsIssue}
                    onChange={(e) => {
                      const follows = e.target.checked;
                      dispatch({
                        type: "replace",
                        state: { ...draft, deliveryDateFollowsIssue: follows, deliveryDate: follows ? issueRef : draft.deliveryDate, dirty: true },
                      });
                    }}
                  />
                  entspricht dem Rechnungsdatum
                </label>
              </div>
            )}
          </EditorField>
          <EditorField label="Leistungszeitraum von" hint="statt eines einzelnen Tages">
            {(id) => (
              <input
                id={id}
                type="date"
                className={inputCls}
                value={draft.deliveryStart}
                onChange={(e) => dispatch({ type: "set", field: "deliveryStart", value: e.target.value })}
              />
            )}
          </EditorField>
          <EditorField label="bis">
            {(id) => (
              <input
                id={id}
                type="date"
                className={inputCls}
                value={draft.deliveryEnd}
                onChange={(e) => dispatch({ type: "set", field: "deliveryEnd", value: e.target.value })}
              />
            )}
          </EditorField>
        </div>
        {deadline && (
          <p className={`text-sm ${deadline.missed ? "font-medium text-stamp" : "text-ink-muted"}`} role={deadline.missed ? "alert" : undefined}>
            Ausstellfrist: bis {deDateKey(deadline.key)} (§ 14a Abs. 1, 3 UStG){deadline.missed ? ", überschritten" : ""}
          </p>
        )}
        {draftLacksDeliveryInfo(draft) && (
          <p className="text-sm text-seal" role="status">
            Leistungszeitpunkt fehlt (§ 14 Abs. 4 Nr. 6 UStG): Setze ein Leistungsdatum oder einen Zeitraum, oder schreibe ein Datum in den Hinweistext. Bei
            Kleinbetragsrechnungen entfällt die Angabe.
          </p>
        )}
      </EditorSection>
    </>
  );
}

function PaymentSection({ draft, dispatch, paymentMethods = [] }: MetaBlockProps) {
  const selectedMethod = paymentMethods.find((m) => m.id === draft.paymentMethodId);
  return (
    <EditorSection id="payment" draft={draft}>
      <div className={sectionGridCls}>
        <EditorField label="Zahlungsmethode">
          {(id) => (
            <select id={id} className={inputCls} value={draft.paymentMethodId} onChange={(e) => dispatch({ type: "set", field: "paymentMethodId", value: e.target.value })}>
              <option value="">— keine —</option>
              {paymentMethods.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          )}
        </EditorField>

        {selectedMethod?.untdidCode && CARD_CODES.has(selectedMethod.untdidCode) && (
          <>
            <EditorField label="Kartennetz">
              {(id) => (
                <>
                  <input
                    id={id}
                    className={inputCls}
                    list="card-network-suggestions"
                    maxLength={35}
                    autoComplete="off"
                    value={draft.cardNetwork}
                    onChange={(e) => dispatch({ type: "set", field: "cardNetwork", value: e.target.value })}
                  />
                  <datalist id="card-network-suggestions">
                    {CARD_NETWORK_SUGGESTIONS.map((n) => (
                      <option key={n} value={n} />
                    ))}
                  </datalist>
                </>
              )}
            </EditorField>
            <EditorField label="Letzte 4 Ziffern">
              {(id) => (
                <input
                  id={id}
                  className={inputCls}
                  inputMode="numeric"
                  maxLength={19}
                  autoComplete="off"
                  value={draft.cardPanTruncated}
                  onChange={(e) => dispatch({ type: "set", field: "cardPanTruncated", value: e.target.value })}
                />
              )}
            </EditorField>
            <EditorField label="Karteninhaber">
              {(id) => (
                <input
                  id={id}
                  className={inputCls}
                  maxLength={70}
                  autoComplete="off"
                  value={draft.cardHolderName}
                  onChange={(e) => dispatch({ type: "set", field: "cardHolderName", value: e.target.value })}
                />
              )}
            </EditorField>
          </>
        )}

        {selectedMethod?.untdidCode === "59" && (
          <p className="text-xs text-ink-muted">Mandat und Gläubiger-ID werden beim Festschreiben übernommen.</p>
        )}
      </div>
      <EditorField label="Zahlungsbedingungen">
        {(id) => (
          <textarea
            id={id}
            className={inputCls}
            rows={2}
            value={draft.paymentTerms}
            onChange={(e) => dispatch({ type: "set", field: "paymentTerms", value: e.target.value })}
          />
        )}
      </EditorField>
    </EditorSection>
  );
}

function TaxSection({ mode, isEdit, draft, dispatch, taxCents = 0 }: MetaBlockProps) {
  const displayCurrency = useEditorCurrency();
  return (
    <EditorSection id="tax" draft={draft}>
      <div className={sectionGridCls}>
        {mode === "INVOICE" && !isEdit && (
          <EditorField label="Typ">
            {(id) => (
              <select
                id={id}
                className={inputCls}
                value={draft.type}
                onChange={(e) => dispatch({ type: "set", field: "type", value: e.target.value as DraftState["type"] })}
              >
                <option value="INVOICE">Rechnung</option>
                <option value="CREDIT_NOTE">Gutschrift</option>
              </select>
            )}
          </EditorField>
        )}

        {mode !== "DELIVERY_NOTE" && (
          <EditorField label="Steuerschema">
            {(id) => (
              <select
                id={id}
                className={inputCls}
                value={draft.taxScheme}
                onChange={(e) => dispatch({ type: "set", field: "taxScheme", value: e.target.value as DraftState["taxScheme"] })}
              >
                {(Object.keys(TAX_SCHEME_LABEL) as DraftState["taxScheme"][]).map((s) => (
                  <option key={s} value={s}>
                    {TAX_SCHEME_LABEL[s]}
                  </option>
                ))}
              </select>
            )}
          </EditorField>
        )}

        {(mode === "INVOICE" || mode === "DOCUMENT") && (
          <EditorField
            label="Währung"
            hint={displayCurrency !== "EUR" ? "Fremdwährung: kein GiroCode; bei Rechnungen werden Kurs und USt in EUR ausgewiesen (Art. 230 MwStSystRL, § 16 Abs. 6 UStG)." : undefined}
          >
            {(id) => (
              <select id={id} className={inputCls} value={displayCurrency} onChange={(e) => dispatch({ type: "set", field: "currency", value: e.target.value })}>
                {currencyOptions(displayCurrency).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            )}
          </EditorField>
        )}

        <EditorField label="Belegsprache" hint="Sprache von PDF, XML-Hinweisen und Pflichthinweis; leer = Sprache des Kunden">
          {(id) => (
            <select id={id} className={inputCls} value={draft.language} onChange={(e) => dispatch({ type: "set", field: "language", value: e.target.value === "en" ? "en" : e.target.value === "de" ? "de" : "" })}>
              {/* Ein gespeicherter Beleg hat immer eine feste Sprache. */}
              {!isEdit && <option value="">Wie Kunde</option>}
              <option value="de">Deutsch</option>
              <option value="en">English</option>
            </select>
          )}
        </EditorField>
      </div>
      {mode === "INVOICE" && displayCurrency !== "EUR" && <FxPreview draft={draft} currency={displayCurrency} taxCents={taxCents} dispatch={dispatch} />}
    </EditorSection>
  );
}

/** Art und Termine, die bei Angebot/AB/Proforma bzw. Lieferschein immer sichtbar neben dem Kunden stehen. */
export function DocumentDatesFields({ mode, isEdit, draft, dispatch }: Pick<MetaBlockProps, "mode" | "isEdit" | "draft" | "dispatch">) {
  if (mode === "DOCUMENT") {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {!isEdit && (
          <EditorField label="Art">
            {(id) => (
              <select id={id} className={`${inputCls} w-full min-w-0`} value={draft.kind} onChange={(e) => dispatch({ type: "set", field: "kind", value: e.target.value as DraftState["kind"] })}>
                <option value="ANGEBOT">Angebot</option>
                <option value="AUFTRAGSBESTAETIGUNG">Auftragsbestätigung</option>
                <option value="PROFORMA">Proforma-Rechnung</option>
              </select>
            )}
          </EditorField>
        )}
        <EditorField label="Gültig bis" hint={isEdit || draft.kind !== "ANGEBOT" ? "optional" : "leer = Frist aus den Einstellungen"}>
          {(id) => (
            <input
              id={id}
              type="date"
              className={`${inputCls} w-full min-w-0`}
              value={draft.validUntil}
              onChange={(e) => dispatch({ type: "set", field: "validUntil", value: e.target.value })}
            />
          )}
        </EditorField>
      </div>
    );
  }
  if (mode === "DELIVERY_NOTE") {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {(["deliveryDate", "shippingDate"] as const).map((field) => (
          <EditorField key={field} label={field === "deliveryDate" ? "Lieferdatum" : "Versanddatum"} hint="optional">
            {(id) => (
              <input id={id} type="date" className={`${inputCls} w-full min-w-0`} value={draft[field]} onChange={(e) => dispatch({ type: "set", field, value: e.target.value })} />
            )}
          </EditorField>
        ))}
      </div>
    );
  }
  return null;
}
