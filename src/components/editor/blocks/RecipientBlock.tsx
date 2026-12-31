"use client";

/**
 * Karte "Kunde": Suche mit "neu anlegen" daneben, rechts davon (`aside`) das, was je Beleg immer sichtbar ist
 * (Zahlungsziel, Gueltigkeit, Liefertermin), darunter die Anschrift und zugeklappte Abschnitte: `children` (Daten) sowie
 * Ansprechpartner und Adressen. Die Adress-Auswahl zeigt alle Adressen des Kunden ohne Filter nach `AddressOption.type`.
 *
 * INVOICE zeigt Rechnungs- UND Lieferadresse, DOCUMENT nur Rechnungsadresse, DELIVERY_NOTE nur Lieferadresse.
 * `TakeOverPrompt` gibt es nur bei Neuanlage von INVOICE/DOCUMENT.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { type DraftState, type DraftAction, type DraftLine, type LineType } from "@/lib/editor/draft";
import type { TaxScheme } from "@/schemas";
import { newLineKey } from "@/lib/editor/ids";
import type { EditorMode } from "@/lib/editor/constants";
import { CustomerPicker } from "../CustomerPicker";
import type { EditorCustomer, EditorCustomerContext } from "@/schemas/lookup";
import { EditorField } from "../EditorField";
import { addressCountryLine } from "@/lib/countries";
import { inputCls } from "@/components/forms/fields";
import { emptyOptionLabel } from "@/lib/forms/optional-select";
import { nextDiscountOnCustomerChange } from "@/lib/forms/discount-prefill";
import { fromCents, fromMilli, fromPermille, fromPrice } from "@/lib/editor/parse";
import { EditorSection, ProblemList, sectionGridCls, useProblemsOf } from "./EditorSection";
import { TakeOverPrompt, type TakeOverPrefillDTO, type TakeOverLineDTO } from "@/components/TakeOverPrompt";

/** Kunde mit Vorgaben und Anschrift (Antwort des Kundenkontexts, `EditorCustomer`). */
export type RecipientCustomerOption = EditorCustomer;

export interface ContactOption {
  id: string;
  customerId: string;
  name: string;
  isDefault?: boolean;
}

export interface AddressOption {
  id: string;
  customerId: string;
  type: string;
  label: string;
  isDefault?: boolean;
}

function discountPercentOf(c: { defaultDiscountPermille?: number | null } | undefined): string {
  return c?.defaultDiscountPermille ? fromPermille(c.defaultDiscountPermille) : "";
}

// Der Satz der Vorlage bleibt stehen: ein inzwischen nicht mehr freigegebener Satz erscheint als
// "nicht mehr zulässig" und wird beim Speichern abgelehnt, statt still ein anderer Satz zu werden.
// Die Steuerkategorie gilt nur zusammen mit dem Steuerschema der Quelle (z. B. Z bei 0 %).
export function takeOverDraftLine(l: TakeOverLineDTO, sourceScheme: string | undefined): DraftLine {
  return {
    key: newLineKey(),
    lineType: l.lineType as LineType,
    description: l.description,
    descriptionLong: l.descriptionLong ?? "",
    articleNumber: l.articleNumber ?? "",
    quantity: fromMilli(l.quantityMilli),
    unit: l.unit,
    price: fromPrice(l),
    taxRate: l.taxRate,
    discountPercent: fromPermille(l.discountPermille),
    discountAmount: fromCents(l.discountCents),
    productId: l.productId ?? null,
    ossCategory: l.ossCategory,
    ...(sourceScheme ? { storedTax: { scheme: sourceScheme as TaxScheme, rate: l.taxRate, lineType: l.lineType as LineType, category: l.taxCategory } } : {}),
  };
}

const TAKE_OVER_BASE_PATH: Partial<Record<EditorMode, string>> = { INVOICE: "/rechnungen", DOCUMENT: "/dokumente" };

export function RecipientBlock({
  mode,
  isEdit,
  draft,
  dispatch,
  customers,
  contacts = [],
  addresses = [],
  onCustomerContext,
  offerLastDocument = false,
  aside,
  children,
}: {
  mode: EditorMode;
  isEdit: boolean;
  draft: DraftState;
  dispatch: (action: DraftAction) => void;
  customers: RecipientCustomerOption[];
  contacts?: ContactOption[];
  addresses?: AddressOption[];
  /** Meldet den frisch geladenen Kundenkontext an den Editor (Kontakte/Adressen je Kunde). */
  onCustomerContext?: (ctx: EditorCustomerContext) => void;
  offerLastDocument?: boolean;
  /** Neben dem Kunden, immer sichtbar. */
  aside?: ReactNode;
  /** Weitere Abschnitte (`EditorSection`) dieser Karte. */
  children?: ReactNode;
}) {
  const problems = useProblemsOf("customer");
  // Fix-Welle B6-Muster: der zuletzt AUTOMATISCH angewendete Rabatt-Default — nur wenn
  // das Feld dem noch entspricht (oder leer ist), ueberschreibt ein weiterer
  // Kundenwechsel es erneut.
  const [appliedDefaultDiscount, setAppliedDefaultDiscount] = useState("");

  const selectedCustomer = customers.find((c) => c.id === draft.customerId);
  const customerContacts = contacts.filter((c) => c.customerId === draft.customerId);
  // Lieferschein: Lieferadresse ist SHIPPING oder OTHER (BILLING lehnt die Domain ab).
  const customerAddresses = addresses.filter((a) => a.customerId === draft.customerId && (mode !== "DELIVERY_NOTE" || a.type !== "BILLING"));
  const hasDefaultContact = customerContacts.some((c) => c.isDefault);
  const hasDefaultBillingAddress = customerAddresses.some((a) => a.type === "BILLING" && a.isDefault);
  // Nur fuer DELIVERY_NOTE verwendet (INVOICEs Lieferadresse-Select nutzt statt der
  // Kundenvorgabe-Beschriftung den statischen Text "wie Rechnungsadresse") — ohne
  // Filterung nach `type`.
  const hasDefaultShippingAddress = customerAddresses.some((a) => a.isDefault);

  // Der Kontext-Abruf ist asynchron: den zum Antwortzeitpunkt aktuellen Entwurf lesen, nicht den des Renders.
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  function selectCustomer(ctx: EditorCustomerContext | null) {
    if (ctx === null) {
      // Auswahl geleert: Kunde und alles, was an ihm haengt, zuruecksetzen (Speichern und Festschreiben verlangen wieder einen Kunden, siehe validateDraft).
      dispatch({ type: "set", field: "customerId", value: "" });
      dispatch({ type: "set", field: "contactPersonId", value: "" });
      dispatch({ type: "set", field: "billingAddressId", value: "" });
      dispatch({ type: "set", field: "shippingAddressId", value: "" });
      return;
    }
    const draft = draftRef.current;
    const customer = ctx.customer;
    const id = customer.id;
    onCustomerContext?.(ctx);
    dispatch({ type: "set", field: "customerId", value: id });
    // Ansprechpartner/Adressen gehoeren zum ALTEN Kunden — beim Kundenwechsel
    // zuruecksetzen, wenn sie nicht (mehr) zum neuen passen.
    if (draft.contactPersonId && !ctx.contacts.some((c) => c.id === draft.contactPersonId)) {
      dispatch({ type: "set", field: "contactPersonId", value: "" });
    }
    if (draft.billingAddressId && !ctx.addresses.some((a) => a.id === draft.billingAddressId)) {
      dispatch({ type: "set", field: "billingAddressId", value: "" });
    }
    if (draft.shippingAddressId && !ctx.addresses.some((a) => a.id === draft.shippingAddressId)) {
      dispatch({ type: "set", field: "shippingAddressId", value: "" });
    }
    // Entwurf bearbeiten: ein leeres Feld heisst dort "keine". Beim Kundenwechsel deshalb die Vorgaben des neuen
    // Kunden sichtbar einsetzen (bei Neuanlage setzt sie der Server).
    if (isEdit && mode === "DELIVERY_NOTE" && id !== draft.customerId) {
      dispatch({ type: "set", field: "contactPersonId", value: ctx.contacts.find((c) => c.isDefault)?.id ?? "" });
      dispatch({ type: "set", field: "shippingAddressId", value: ctx.addresses.find((a) => a.type === "SHIPPING" && a.isDefault)?.id ?? "" });
    }
    if (!isEdit) {
      if (mode === "INVOICE" || mode === "DOCUMENT") {
        dispatch({ type: "suggestCurrency", value: customer.defaultCurrency ?? "" });
      }
      // Phase 16b: Belegsprache folgt dem Kunden (Server-Kette: Kunde, sonst de); eine vom
      // Nutzer gewaehlte Sprache bleibt (languageTouched).
      dispatch({ type: "suggestLanguage", value: customer.language === "en" ? "en" : "" });
      if (mode === "INVOICE") {
        dispatch({ type: "set", field: "paymentMethodId", value: customer.defaultPaymentMethodId ?? "" });
      }
      const nextDiscount = nextDiscountOnCustomerChange(draft.documentDiscountPercent, appliedDefaultDiscount, discountPercentOf(customer));
      if (nextDiscount.apply) {
        dispatch({ type: "set", field: "documentDiscountPercent", value: nextDiscount.value });
        setAppliedDefaultDiscount(nextDiscount.value);
      }
    }
  }

  function applyTakeOver(prefill: TakeOverPrefillDTO) {
    const next: DraftState = { ...draft, dirty: true };
    if (prefill.lines?.length) next.lines = prefill.lines.map((l) => takeOverDraftLine(l, prefill.taxScheme));
    // Fix 1 (Koordinator-Ruling): `buildTakeOverPrefill` (src/domain/document/take-over.ts)
    // liest `headerText`/`footerText` bereits fuer BEIDE Quellbelege (Invoice UND Quote,
    // L127-129/147-149) — seit HeadTextBlock Kopftext an `headerText` bindet (statt vorher
    // an `notes`), gilt das jetzt auch fuer INVOICE, nicht mehr nur DOCUMENT.
    // `deliveryTerms` bleibt DOCUMENT-only (Invoice kennt kein eigenes Feld dafuer).
    if (mode === "INVOICE" || mode === "DOCUMENT") {
      if (prefill.headerText != null) next.headerText = prefill.headerText;
      if (prefill.footerText != null) next.footerText = prefill.footerText;
    }
    if (mode === "DOCUMENT" && prefill.deliveryTerms != null) next.deliveryTerms = prefill.deliveryTerms;
    if (prefill.paymentTerms != null) next.paymentTerms = prefill.paymentTerms;
    if (prefill.documentDiscount) {
      next.documentDiscountPercent = fromPermille(prefill.documentDiscount.permille);
      next.documentDiscountAmount = fromCents(prefill.documentDiscount.cents);
    }
    if (prefill.documentCharge) {
      next.documentChargePercent = fromPermille(prefill.documentCharge.permille);
      next.documentChargeAmount = fromCents(prefill.documentCharge.cents);
      next.documentChargeReason = prefill.documentCharge.reason ?? "";
    }
    if (mode === "INVOICE" && prefill.skonto) {
      const { permille1, days1, permille2, days2 } = prefill.skonto;
      next.skonto1Percent = permille1 ? fromPermille(permille1) : "";
      next.skonto1Days = days1 ? String(days1) : "";
      next.skonto2Percent = permille2 ? fromPermille(permille2) : "";
      next.skonto2Days = days2 ? String(days2) : "";
    }
    dispatch({ type: "replace", state: next });
  }

  const takeOverKind = mode === "INVOICE" ? "INVOICE" : draft.kind === "AUFTRAGSBESTAETIGUNG" ? "ORDER_CONFIRMATION" : "QUOTE";
  const takeOverBasePath = TAKE_OVER_BASE_PATH[mode];

  return (
    <div className="@container rounded-[var(--radius-card)] border border-rule bg-sheet px-4 pb-1 pt-4">
      <div className="grid grid-cols-1 gap-4 pb-4 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <div className="min-w-0 space-y-3">
          <EditorField label="Kunde" required>
            {/* Auch beim Bearbeiten waehlbar: bearbeitbar sind nur Entwuerfe. */}
            {() => <CustomerPicker value={draft.customerId} initialCustomer={selectedCustomer ?? null} onChange={selectCustomer} />}
          </EditorField>
          <ProblemList texts={problems} />

          {selectedCustomer && (selectedCustomer.addressLine1 || selectedCustomer.city) && (
            <div className="text-sm text-ink-muted">
              {selectedCustomer.addressLine1}
              {selectedCustomer.addressLine1 && <br />}
              {[selectedCustomer.postalCode, selectedCustomer.city].filter(Boolean).join(" ")}
              {addressCountryLine(selectedCustomer.countryCode) && (
                <>
                  <br />
                  {addressCountryLine(selectedCustomer.countryCode)}
                </>
              )}
            </div>
          )}
        </div>
        {aside && <div className="min-w-0">{aside}</div>}
      </div>

      {!isEdit && draft.customerId && (mode === "INVOICE" || mode === "DOCUMENT") && takeOverBasePath && (
        <div className="pb-4 empty:hidden">
          <TakeOverPrompt enabled={offerLastDocument} customerId={draft.customerId} kind={takeOverKind} documentDetailBasePath={takeOverBasePath} onApply={applyTakeOver} />
        </div>
      )}

      <div className="border-t border-rule">
        {children}
        <EditorSection id="contact" draft={draft}>
          <div className={sectionGridCls}>
            <EditorField label="Ansprechpartner">
              {(id) => (
                <select id={id} className={inputCls} value={draft.contactPersonId} onChange={(e) => dispatch({ type: "set", field: "contactPersonId", value: e.target.value })}>
                  <option value="">{emptyOptionLabel(hasDefaultContact)}</option>
                  {customerContacts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
            </EditorField>

            {(mode === "INVOICE" || mode === "DOCUMENT") && (
              <EditorField label="Rechnungsadresse">
                {(id) => (
                  <select id={id} className={inputCls} value={draft.billingAddressId} onChange={(e) => dispatch({ type: "set", field: "billingAddressId", value: e.target.value })}>
                    <option value="">{emptyOptionLabel(hasDefaultBillingAddress)}</option>
                    {customerAddresses.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                )}
              </EditorField>
            )}

            {mode === "INVOICE" && (
              <EditorField label="Lieferadresse">
                {(id) => (
                  <select id={id} className={inputCls} value={draft.shippingAddressId} onChange={(e) => dispatch({ type: "set", field: "shippingAddressId", value: e.target.value })}>
                    <option value="">wie Rechnungsadresse</option>
                    {customerAddresses.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                )}
              </EditorField>
            )}

            {mode === "DELIVERY_NOTE" && (
              <EditorField label="Lieferadresse">
                {(id) => (
                  <select id={id} className={inputCls} value={draft.shippingAddressId} onChange={(e) => dispatch({ type: "set", field: "shippingAddressId", value: e.target.value })}>
                    <option value="">{emptyOptionLabel(hasDefaultShippingAddress)}</option>
                    {customerAddresses.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                )}
              </EditorField>
            )}
          </div>
        </EditorSection>
      </div>
    </div>
  );
}
