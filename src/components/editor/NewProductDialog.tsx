"use client";

/**
 * "Neues Produkt"-Dialog (Phase 4b, Produkt-Picker Inline-Anlage): natives <dialog>,
 * legt ueber die Server Action createProductInline ein Produkt an (dieselbe Domain/Zod
 * wie ProductForm/saveProduct) und uebergibt es an den Aufrufer, statt zu redirecten.
 */
import { useRef, useState } from "react";
import { createProductInline, type CreateProductInlineResult } from "@/app/actions/masterdata";
import { defaultTaxRate, taxRateOptions } from "@/lib/editor/constants";
import { LONG_TEXT_MAX } from "@/schemas";

export interface InlineProduct {
  id: string;
  name: string;
  description: string | null;
  articleNumber: string | null;
  unit: string;
  netPriceCents: number;
  priceIncludesTax: boolean;
  taxRate: number;
  taxCategory: string;
}

export function NewProductDialog({
  onCreated,
  taxRates,
  smallBusiness = false,
}: {
  onCreated: (p: InlineProduct) => void;
  taxRates: readonly number[];
  smallBusiness?: boolean;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [articleNumber, setArticleNumber] = useState("");
  const [unit, setUnit] = useState("C62");
  const [netPrice, setNetPrice] = useState("");
  const [description, setDescription] = useState("");
  const [taxRate, setTaxRate] = useState(() => defaultTaxRate(taxRates));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function open() {
    setError(null);
    dialogRef.current?.showModal();
  }
  function close() {
    dialogRef.current?.close();
  }

  async function submit() {
    // Kein `required` an den Feldern: Der Dialog sitzt auch in Formularen (Abo-Editor); ein
    // verstecktes Pflichtfeld wuerde dort das Absenden des ganzen Formulars blockieren.
    if (!name.trim() || !netPrice.trim()) {
      setError("Bitte Bezeichnung und Preis ausfüllen.");
      return;
    }
    setBusy(true);
    setError(null);
    const result: CreateProductInlineResult = await createProductInline({
      name,
      description: description.trim() || undefined,
      articleNumber: articleNumber || undefined,
      unit,
      netPrice,
      priceIncludesTax: smallBusiness,
      taxRate,
      differential: false,
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onCreated(result.product);
    setName("");
    setDescription("");
    setArticleNumber("");
    setNetPrice("");
    close();
  }

  const input = "rounded-md border border-rule-strong px-3 py-2 text-sm focus:border-pen";

  return (
    <>
      <button type="button" onClick={open} className="text-xs font-medium text-pen hover:underline">
        + Neues Produkt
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
          // In der Beschreibung ist Enter ein Zeilenumbruch.
          if (e.key === "Enter" && !busy && !(e.target instanceof HTMLTextAreaElement)) {
            e.preventDefault();
            void submit();
          }
        }}
      >
        <div className="space-y-3 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-ink">Neues Produkt</h3>
            <button type="button" onClick={close} className="text-ink-muted hover:text-ink-soft">
              ✕
            </button>
          </div>
          {error && <div className="rounded-md border border-stamp/30 bg-stamp/10 p-2 text-sm text-stamp">{error}</div>}
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Bezeichnung</span>
            <input className={input} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Beschreibung (optional)</span>
            <textarea className={input} rows={2} maxLength={LONG_TEXT_MAX} value={description} onChange={(e) => setDescription(e.target.value)} />
            <span className="text-xs text-ink-muted">Steht auf dem Beleg als Langtext unter der Bezeichnung.</span>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Artikelnummer (optional)</span>
            <input className={input} value={articleNumber} onChange={(e) => setArticleNumber(e.target.value)} />
          </label>
          <div className={smallBusiness ? "grid grid-cols-2 gap-2" : "grid grid-cols-3 gap-2"}>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Einheit</span>
              <input className={input} value={unit} onChange={(e) => setUnit(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">{smallBusiness ? "Endpreis €" : "Preis netto €"}</span>
              <input className={input} value={netPrice} onChange={(e) => setNetPrice(e.target.value)} placeholder="0,00" />
            </label>
            {!smallBusiness && (
              <label className="flex flex-col gap-1 text-sm">
                <span className="font-medium text-ink-soft">USt-Satz</span>
                <select className={input} value={taxRate} onChange={(e) => setTaxRate(Number(e.target.value))}>
                  {taxRateOptions(taxRates).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {smallBusiness && <p className="text-xs text-ink-muted">Genau dieser Betrag steht auf dem Beleg, ohne Umsatzsteuer.</p>}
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
