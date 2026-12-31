"use client";

import { useActionState } from "react";
import { saveCustomer } from "@/app/actions/masterdata";
import type { ActionResult } from "@/app/actions/result";
import { ActionForm } from "./ActionForm";
import { CountryField } from "./CountryField";
import { EasSchemeField } from "./EasSchemeField";
import { TextField, SelectField, TextAreaField, SubmitButton, ErrorBanner } from "./fields";

const SEPA_MANDATE_FIELDS = ["sepaMandateReference", "sepaMandateSignedAt", "sepaDebitIban", "sepaDebitAccountName"] as const;

export interface CustomerFormData {
  id: string;
  type: string;
  name: string;
  contactName: string | null;
  addressLine1: string;
  addressLine2: string | null;
  postalCode: string;
  city: string;
  countryCode: string;
  email: string | null;
  phone: string | null;
  vatId: string | null;
  leitwegId: string | null;
  peppolId: string | null;
  peppolScheme: string | null;
  legalRegistrationId: string | null;
  customerNumber: string | null;
  defaultPaymentTermsDays: number | null;
  defaultPaymentMethodId: string | null;
  notes: string | null;
  deliveryChannel?: string;
  /** NULL = Voreinstellung der Organisation | NONE | MOLLIE | STRIPE */
  onlinePaymentProvider?: string | null;
  sepaMandateReference?: string | null;
  /** YYYY-MM-DD */
  sepaMandateSignedAt?: string | null;
  sepaDebitIban?: string | null;
  sepaDebitAccountName?: string | null;
  /** DATEV-Debitorennummer (nur beim Bearbeiten). */
  datevAccount?: number | null;
  /** Nach dem ersten Export gesperrt. */
  datevAccountLocked?: boolean;
}

/** Auswahl "Wie Voreinstellung / Keine / Mollie / Stripe" (leer = NULL = Voreinstellung der Organisation). */
export const ONLINE_PROVIDER_CHOICES = [
  { value: "", label: "Wie Voreinstellung" },
  { value: "NONE", label: "Keine" },
  { value: "MOLLIE", label: "Mollie" },
  { value: "STRIPE", label: "Stripe" },
];

export interface PaymentMethodOption {
  id: string;
  name: string;
}

export function CustomerForm({
  customer,
  paymentMethods = [],
}: {
  customer?: CustomerFormData | null;
  paymentMethods?: PaymentMethodOption[];
}) {
  const [state, action] = useActionState<ActionResult, FormData>(saveCustomer, { ok: false });

  return (
    <ActionForm action={action} state={state} className="space-y-5">
      <ErrorBanner message={state.error} />
      {customer && <input type="hidden" name="id" value={customer.id} />}

      <div className="grid gap-4 rounded-[var(--radius-card)] border border-rule bg-sheet p-5 sm:grid-cols-2">
        <SelectField
          label="Typ"
          name="type"
          defaultValue={customer?.type}
          options={[
            { value: "BUSINESS", label: "Unternehmen (B2B)" },
            { value: "CONSUMER", label: "Privatperson (B2C)" },
          ]}
        />
        <TextField label="Name / Firma" name="name" defaultValue={customer?.name} required />
        <TextField label="Ansprechpartner" name="contactName" defaultValue={customer?.contactName} />
        <TextField label="USt-IdNr." name="vatId" defaultValue={customer?.vatId} placeholder="DE…" hint="Pflicht bei ig. Lieferung/Leistung." />
        <TextField label="Straße & Nr." name="addressLine1" defaultValue={customer?.addressLine1} required />
        <TextField label="Adresszusatz" name="addressLine2" defaultValue={customer?.addressLine2} />
        <TextField label="PLZ" name="postalCode" defaultValue={customer?.postalCode} required />
        <TextField label="Ort" name="city" defaultValue={customer?.city} required />
        <CountryField label="Land" name="countryCode" defaultValue={customer?.countryCode ?? "DE"} />
        <TextField label="E-Mail" name="email" type="email" defaultValue={customer?.email} />
        <TextField label="Telefon" name="phone" defaultValue={customer?.phone} />
        <TextField label="Leitweg-ID (B2G)" name="leitwegId" defaultValue={customer?.leitwegId} hint="Nur für Rechnungen an öffentliche Auftraggeber." />
        <TextField label="Peppol-ID / E-Rechnung-Adresse" name="peppolId" defaultValue={customer?.peppolId} hint="Optional — Empfängeradresse (BT-49); dazu das Schema wählen." />
        <EasSchemeField label="Schema der Peppol-ID" name="peppolScheme" defaultValue={customer?.peppolScheme} allowEmpty />
        <TextField
          label="Handelsregisternummer (BT-47)"
          name="legalRegistrationId"
          defaultValue={customer?.legalRegistrationId}
          placeholder="HRB 12345"
          hint="für Reverse Charge ohne USt-IdNr."
        />
        <TextField
          label="Kundennummer"
          name="customerNumber"
          defaultValue={customer?.customerNumber}
          placeholder="wird automatisch vergeben"
          hint="Leer lassen für automatische Vergabe aus dem Nummernkreis."
        />
        <TextField
          label="Zahlungsziel (Tage)"
          name="defaultPaymentTermsDays"
          type="number"
          defaultValue={customer?.defaultPaymentTermsDays != null ? String(customer.defaultPaymentTermsDays) : ""}
          placeholder="Standard (Zahlungsmethode/Einstellungen)"
          hint="Leer lassen, um die Frist der Zahlungsmethode bzw. der Voreinstellung zu übernehmen."
        />
        <SelectField
          label="Standard-Zahlungsmethode"
          name="defaultPaymentMethodId"
          defaultValue={customer?.defaultPaymentMethodId ?? ""}
          options={[{ value: "", label: "— keine —" }, ...paymentMethods.map((m) => ({ value: m.id, label: m.name }))]}
          hint="Wird bei neuen Rechnungen für diesen Kunden vorbelegt."
        />
        <SelectField
          label="Online-Zahlung (Bezahllink)"
          name="onlinePaymentProvider"
          defaultValue={customer?.onlinePaymentProvider ?? ""}
          options={ONLINE_PROVIDER_CHOICES}
          hint="Gilt, wenn die Zahlungsmethode der Rechnung nichts vorgibt."
        />
        <SelectField
          label="Versandart für Mahnungen"
          name="deliveryChannel"
          defaultValue={customer?.deliveryChannel ?? "EMAIL"}
          options={[
            { value: "EMAIL", label: "E-Mail" },
            { value: "POST", label: "Post" },
            { value: "EMAIL_AND_POST", label: "E-Mail und Post" },
          ]}
          hint="Maßgeblich, wenn die Mahnstufe „Kundenvorgabe“ verwendet. Der Postversand muss unter Einstellungen eingeschaltet sein."
        />
        {customer && customer.datevAccount !== undefined && (
          <TextField
            label="DATEV-Debitorennummer"
            name="datevAccount"
            type="number"
            defaultValue={customer.datevAccount != null ? String(customer.datevAccount) : ""}
            disabled={customer.datevAccountLocked === true}
            placeholder="wird beim DATEV-Export vergeben"
            hint={
              customer.datevAccountLocked
                ? "Nach dem ersten DATEV-Export gesperrt und nicht mehr änderbar."
                : "Optional. Leer lassen für automatische Vergabe beim ersten Export."
            }
          />
        )}
        <TextAreaField label="Notiz" name="notes" defaultValue={customer?.notes} className="sm:col-span-2" />
      </div>

      <section className="space-y-4 rounded-[var(--radius-card)] border border-rule bg-sheet p-5">
        <h2 className="font-semibold text-ink">SEPA-Lastschriftmandat</h2>
        <p className="text-xs text-ink-muted">Nur für Kunden, die per Lastschrift zahlen. Mandatsreferenz und IBAN gehören zusammen. Zum Entfernen „Mandat entfernen“ wählen und speichern.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="Mandatsreferenz" name="sepaMandateReference" defaultValue={customer?.sepaMandateReference} autoComplete="off" />
          <TextField label="Datum der Unterschrift" name="sepaMandateSignedAt" type="date" defaultValue={customer?.sepaMandateSignedAt} />
          <TextField label="IBAN des belasteten Kontos" name="sepaDebitIban" defaultValue={customer?.sepaDebitIban} autoComplete="off" />
          <TextField label="Kontoinhaber/-in" name="sepaDebitAccountName" defaultValue={customer?.sepaDebitAccountName} autoComplete="off" />
        </div>
        <button
          type="button"
          className="text-sm text-ink-muted underline hover:text-ink"
          onClick={(e) => {
            const form = e.currentTarget.form;
            if (!form) return;
            for (const name of SEPA_MANDATE_FIELDS) {
              const el = form.elements.namedItem(name);
              if (el instanceof HTMLInputElement) el.value = "";
            }
          }}
        >
          Mandat entfernen
        </button>
      </section>

      <SubmitButton>Kunde speichern</SubmitButton>
    </ActionForm>
  );
}
