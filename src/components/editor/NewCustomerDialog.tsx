"use client";

/**
 * "Neuen Kunden anlegen"-Dialog (Phase 11c, Task 3 — CustomerPicker Inline-Anlage):
 * natives <dialog>, legt ueber die Server Action createCustomerInline einen Kunden an
 * (dieselbe Domain/Zod wie CustomerForm/saveCustomer) und uebergibt ihn an den Aufrufer,
 * statt zu redirecten.
 */
import { useRef, useState } from "react";
import { createCustomerInline, type CreateCustomerInlineResult } from "@/app/actions/masterdata";
import { inputCls } from "@/components/forms/fields";
import { SearchSelect } from "@/components/ui/SearchSelect";
import { countryOptions } from "@/lib/countries";
import type { CustomerInput } from "@/schemas";
import type { EditorCustomer } from "@/schemas/lookup";

/** Neu angelegter Kunde im Format des Editor-Kontexts (ohne Kontakte/Adressen). */
export type InlineCustomer = EditorCustomer;

/** Vorbelegung, z. B. aus einem ausgelesenen Beleg. */
export interface NewCustomerInitial {
  name?: string | null;
  addressLine1?: string | null;
  postalCode?: string | null;
  city?: string | null;
  countryCode?: string | null;
  email?: string | null;
  vatId?: string | null;
}

export function NewCustomerDialog({ onCreated, initial }: { onCreated: (c: InlineCustomer) => void; initial?: NewCustomerInitial }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [type, setType] = useState<CustomerInput["type"]>("BUSINESS");
  const [name, setName] = useState("");
  const [addressLine1, setAddressLine1] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [city, setCity] = useState("");
  // null = Land der Firma aus den Einstellungen (wird serverseitig eingesetzt, wie im Kundenformular das Standardland).
  const [countryCode, setCountryCode] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [vatId, setVatId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function open() {
    setError(null);
    // Nur leere Felder vorbelegen: Getipptes bleibt beim erneuten Oeffnen stehen.
    if (initial) {
      setName((v) => v || (initial.name ?? ""));
      setAddressLine1((v) => v || (initial.addressLine1 ?? ""));
      setPostalCode((v) => v || (initial.postalCode ?? ""));
      setCity((v) => v || (initial.city ?? ""));
      setCountryCode((v) => v ?? initial.countryCode ?? null);
      setEmail((v) => v || (initial.email ?? ""));
      setVatId((v) => v || (initial.vatId ?? ""));
    }
    dialogRef.current?.showModal();
  }
  function close() {
    dialogRef.current?.close();
  }

  async function submit() {
    // M12 (Abschluss-Review): vorher stille Rueckkehr — ohne <form> greifen die
    // `required`-Attribute nicht, der Nutzer bekam also gar keine Rueckmeldung, warum
    // "Anlegen und übernehmen" nichts tut.
    if (!name.trim() || !addressLine1.trim() || !postalCode.trim() || !city.trim()) {
      setError("Bitte Name, Straße und Hausnummer, PLZ und Ort ausfüllen.");
      return;
    }
    setBusy(true);
    setError(null);
    const result: CreateCustomerInlineResult = await createCustomerInline({
      name,
      type,
      addressLine1,
      postalCode,
      city,
      countryCode: countryCode ?? undefined,
      email: email || undefined,
      vatId: vatId || undefined,
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onCreated({
      id: result.customer.id,
      name: result.customer.name,
      customerNumber: result.customer.customerNumber,
      email: result.customer.email,
      invoiceEmail: null,
      defaultPaymentMethodId: result.customer.defaultPaymentMethodId ?? null,
      defaultDiscountPermille: null,
      defaultCurrency: null,
      language: null,
      defaultPaymentTermsDays: null,
      addressLine1: addressLine1.trim(),
      postalCode: postalCode.trim(),
      city: city.trim(),
      countryCode: result.customer.countryCode,
      vatId: vatId.trim() || null,
      isArchived: false,
    });
    setName("");
    setAddressLine1("");
    setPostalCode("");
    setCity("");
    setCountryCode(null);
    setEmail("");
    setVatId("");
    close();
  }

  return (
    <>
      <button type="button" onClick={open} className="text-xs font-medium text-pen hover:underline">
        + Neuen Kunden anlegen
      </button>
      {/* M5 (Abschluss-Review): `DocumentEditor` rendert seit Task 6 gar kein `<form>`
          mehr (`grep -rn "<form" src/components/editor` findet ausser diesem Kommentar
          keinen Treffer) — der urspruengliche Grund ("verschachteltes <form> waere
          ungueltiges HTML") besteht also nicht mehr, der Verzicht auf ein eigenes
          `<form>` bleibt trotzdem richtig: ohne `<form>` gibt es kein `type="submit"`,
          das versehentlich den ganzen Editor abschicken koennte — Speichern laeuft
          bewusst ueber einen normalen Button-Klick. */}
      <dialog
        ref={dialogRef}
        className="w-full max-w-md rounded-lg border border-rule p-0 backdrop:bg-ink/40"
        onKeyDown={(e) => {
          // M12 (Abschluss-Review): vorher fing der Dialog JEDES Enter ab, auch mit Fokus
          // auf „Abbrechen"/„✕" — `preventDefault()` unterdrueckte dort die native
          // Button-Aktivierung und loeste stattdessen `submit()` aus. Jetzt nur noch, wenn
          // der Fokus tatsaechlich in einem Eingabefeld liegt.
          // Enter in der Laenderauswahl waehlt dort einen Eintrag (Combobox) und legt nichts an.
          if (e.key !== "Enter" || e.defaultPrevented || busy || !(e.target instanceof HTMLInputElement) || e.target.getAttribute("role") === "combobox") return;
          e.preventDefault();
          void submit();
        }}
      >
        <div className="space-y-3 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-ink">Neuen Kunden anlegen</h3>
            <button type="button" onClick={close} className="text-ink-muted hover:text-ink-soft">
              ✕
            </button>
          </div>
          {error && <div className="rounded-md border border-stamp/30 bg-stamp/10 p-2 text-sm text-stamp">{error}</div>}
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Typ</span>
              <select className={inputCls} value={type} onChange={(e) => setType(e.target.value as CustomerInput["type"])}>
                <option value="BUSINESS">Firma</option>
                <option value="CONSUMER">Privatperson</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">USt-IdNr. (optional)</span>
              <input className={inputCls} value={vatId} onChange={(e) => setVatId(e.target.value)} />
            </label>
          </div>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Name</span>
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Straße und Hausnummer</span>
            <input className={inputCls} value={addressLine1} onChange={(e) => setAddressLine1(e.target.value)} required />
          </label>
          <div className="grid grid-cols-3 gap-2">
            <label className="col-span-1 flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">PLZ</span>
              <input className={inputCls} value={postalCode} onChange={(e) => setPostalCode(e.target.value)} required />
            </label>
            <label className="col-span-2 flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Ort</span>
              <input className={inputCls} value={city} onChange={(e) => setCity(e.target.value)} required />
            </label>
          </div>
          <div className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Land</span>
            <SearchSelect
              label="Land"
              value={countryCode}
              options={countryOptions()}
              emptyOptionLabel="Standard der Firma"
              placeholder="Standard der Firma"
              onChange={(id) => setCountryCode(id)}
            />
          </div>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">E-Mail (optional)</span>
            <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={close} className="text-sm text-ink-muted hover:text-ink">
              Abbrechen
            </button>
            <button type="button" onClick={() => void submit()} disabled={busy} className="rounded-md bg-pen px-4 py-2 text-sm font-medium text-on-accent hover:bg-pen-strong disabled:opacity-60">
              {busy ? "Speichern…" : "Anlegen und übernehmen"}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
