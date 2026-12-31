"use client";

import { useActionState } from "react";
import { productEndPriceCents } from "@/lib/small-business";
import { saveProduct } from "@/app/actions/masterdata";
import type { ActionResult } from "@/app/actions/result";
import { ActionForm } from "./ActionForm";
import { OSS_CATEGORY_LABELS, type OssCategory } from "@/schemas/oss";
import { defaultTaxRate, taxRateOptions } from "@/lib/editor/constants";
import { formatTaxPercent } from "@/lib/tax-rate";
import { TextField, SelectField, TextAreaField, CheckboxField, SubmitButton, ErrorBanner } from "./fields";

export interface ProductFormData {
  id: string;
  name: string;
  description: string | null;
  articleNumber: string | null;
  unit: string;
  netPriceCents: number;
  /** true: `netPriceCents` ist der Endpreis. */
  priceIncludesTax: boolean;
  taxRate: number;
  differential: boolean;
  ossCategory?: string;
}

export function ProductForm({
  product,
  taxRates,
  smallBusiness = false,
}: {
  product?: ProductFormData | null;
  /** Org-eigene Steuersatz-Liste (Phase 12c, Fix-Welle I2) — dieselbe Quelle
   *  (`taxRateOptions`, `@/lib/editor/constants`) wie der Beleg-Editor; die Server-Seite
   *  laedt sie ueber `loadDocumentSettings`. Ersetzt die vorher fest verdrahteten 19/7/0. */
  taxRates: readonly number[];
  /** Kleinunternehmer (§ 19): Endpreis statt Netto, Steuersatz nur als Vormerkung. */
  smallBusiness?: boolean;
}) {
  const [state, action] = useActionState<ActionResult, FormData>(saveProduct, { ok: false });
  const baseOptions = taxRateOptions(taxRates).map((o) => ({ value: String(o.value), label: o.label }));
  // Wie LineRow.tsx (Editor): ein bestehendes Produkt kann einen Satz tragen, der
  // inzwischen nicht mehr in der Org-Liste steht (`updateProduct` erlaubt ihn ueber
  // `existing`, GoBD-Parallele) — die Auswahl bleibt trotzdem sichtbar/waehlbar statt
  // ihn stillschweigend zu verlieren (M4-Klasse).
  const options =
    product && !baseOptions.some((o) => o.value === String(product.taxRate))
      ? [...baseOptions, { value: String(product.taxRate), label: `${formatTaxPercent(product.taxRate)} (nicht mehr zulässig)` }]
      : baseOptions;

  const initialRate = product ? String(product.taxRate) : String(defaultTaxRate(taxRates));
  // Kleinunternehmer sehen und pflegen immer den Endpreis, auch bei frueher netto erfassten Produkten.
  const initialPrice = product ? ((smallBusiness ? productEndPriceCents(product) : product.netPriceCents) / 100).toFixed(2) : "";
  const taxRateField = (
    <SelectField
      label="USt-Satz"
      name="taxRate"
      defaultValue={initialRate}
      options={options}
      hint={smallBusiness ? "Erscheint auf keinem Beleg. Er zählt erst, wenn du zur Regelbesteuerung wechselst: Dein Endpreis bleibt dann gleich, die USt wird herausgerechnet." : undefined}
    />
  );

  return (
    <ActionForm action={action} state={state} className="space-y-5">
      <ErrorBanner message={state.error} />
      {product && <input type="hidden" name="id" value={product.id} />}

      <div className="grid gap-4 rounded-[var(--radius-card)] border border-rule bg-sheet p-5 sm:grid-cols-2">
        <TextField label="Bezeichnung" name="name" defaultValue={product?.name} required className="sm:col-span-2" />
        <TextAreaField label="Beschreibung" name="description" defaultValue={product?.description} className="sm:col-span-2" hint="Wird bei der Auswahl des Artikels in den Langtext der Position übernommen." />
        <TextField
          label="Artikelnummer"
          name="articleNumber"
          defaultValue={product?.articleNumber}
          placeholder="wird automatisch vergeben"
          hint="Leer lassen für automatische Vergabe aus dem Nummernkreis."
        />
        <TextField
          label="Einheit (UN/ECE)"
          name="unit"
          defaultValue={product?.unit ?? "C62"}
          hint="z. B. C62 = Stück, HUR = Stunde, KGM = kg, MTR = m, DAY = Tag"
        />
        <TextField
          label={smallBusiness ? "Endpreis (€)" : "Preis (€)"}
          name="netPrice"
          defaultValue={initialPrice}
          required
          placeholder="0,00"
          hint={smallBusiness ? "Genau dieser Betrag steht auf Angebot und Rechnung, ohne Umsatzsteuer." : undefined}
        />
        {smallBusiness ? (
          <input type="hidden" name="priceMode" value="gross" />
        ) : (
          <SelectField
            label="Der Preis ist"
            name="priceMode"
            defaultValue={product?.priceIncludesTax ? "gross" : "net"}
            options={[
              { value: "net", label: "netto" },
              { value: "gross", label: "Endpreis (inkl. USt)" },
            ]}
          />
        )}
        {smallBusiness ? (
          <details className="text-sm sm:col-span-2">
            <summary className="cursor-pointer text-ink-muted">Für einen späteren Wechsel zur Regelbesteuerung</summary>
            <div className="mt-2 sm:w-1/2">{taxRateField}</div>
          </details>
        ) : (
          taxRateField
        )}
        <CheckboxField label="Differenzbesteuerung (§ 25a)" name="differential" defaultChecked={product?.differential} hint="Für Gebrauchtwaren/Refurb." />
        <SelectField
          label="OSS-Kategorie"
          name="ossCategory"
          defaultValue={product?.ossCategory ?? "NONE"}
          options={(Object.keys(OSS_CATEGORY_LABELS) as OssCategory[]).map((value) => ({ value, label: OSS_CATEGORY_LABELS[value] }))}
          hint="Für die OSS-Schwelle bei EU-Privatkunden (Zählweise „Nur Positionen mit OSS-Kategorie“)."
          className="sm:col-span-2"
        />
      </div>

      <SubmitButton>Produkt speichern</SubmitButton>
    </ActionForm>
  );
}
