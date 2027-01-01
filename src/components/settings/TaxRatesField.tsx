"use client";

/**
 * Steuersatz-Liste in Einstellungen → Belege (Phase 12c, §33): Chip-Liste mit ×-Knopf je
 * Satz, Eingabefeld (0-100, Komma oder Punkt, bis zu 2 Nachkommastellen) + "Hinzufügen", 1-30 Einträge. Der Zustand landet
 * in einem versteckten `<input type="hidden" name="taxRates">` innerhalb des bestehenden
 * `<form action={action}>` von `DocumentSettingsForm` — `saveDocumentSettingsAction` liest
 * ihn per JSON.parse, `taxRatesSchema` validiert serverseitig (Dedup/Sortierung übernimmt
 * `normalizeTaxRates` beim Speichern).
 *
 * Fix-Welle 12a (Lehre): das Eingabefeld haelt waehrend des Tippens den Rohtext (`draft`)
 * — KEIN Klemmen bei jedem Tastendruck (siehe `parseClampedNumberInput`-Kommentar). Der
 * Wert wird erst beim Klick auf "Hinzufügen" (bzw. Enter) geparst/validiert.
 */
import { useState } from "react";
import { inputCls } from "@/components/forms/fields";
import { MAX_TAX_RATES, formatTaxPercent, parseTaxRateInput } from "@/lib/tax-rate";

const MIN_RATES = 1;

export function TaxRatesField({ initial }: { initial: number[] }) {
  const [rates, setRates] = useState<number[]>(() => [...initial].sort((a, b) => b - a));
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  function addRate() {
    const trimmed = draft.trim();
    if (trimmed === "") return;
    const n = parseTaxRateInput(trimmed);
    if (n === null) {
      setError("Steuersatz muss zwischen 0 und 100 liegen und darf höchstens 2 Nachkommastellen haben (z. B. 25,5).");
      return;
    }
    if (rates.includes(n)) {
      setDraft("");
      setError(null);
      return;
    }
    if (rates.length >= MAX_TAX_RATES) {
      setError(`Maximal ${MAX_TAX_RATES} Sätze.`);
      return;
    }
    setRates((rs) => [...rs, n].sort((a, b) => b - a));
    setDraft("");
    setError(null);
  }

  function removeRate(n: number) {
    if (rates.length <= MIN_RATES) return;
    setRates((rs) => rs.filter((r) => r !== n));
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {rates.map((r) => (
          <span key={r} className="inline-flex items-center gap-1 rounded-full bg-well px-3 py-0.5 text-sm text-ink-soft">
            {formatTaxPercent(r)}
            <button
              type="button"
              onClick={() => removeRate(r)}
              disabled={rates.length <= MIN_RATES}
              className="-mr-2 inline-flex size-7 items-center justify-center rounded-full text-ink-muted hover:bg-sheet hover:text-stamp disabled:cursor-not-allowed disabled:opacity-40"
              aria-label={`${formatTaxPercent(r)} entfernen`}
            >
              ×
            </button>
          </span>
        ))}
      </div>

      <div className="flex items-center gap-2">
        <input
          type="text"
          inputMode="decimal"
          placeholder="25,5"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addRate();
            }
          }}
          className={`${inputCls} w-24`}
          aria-label="Neuer Steuersatz in Prozent"
          disabled={rates.length >= MAX_TAX_RATES}
        />
        <button
          type="button"
          onClick={addRate}
          disabled={rates.length >= MAX_TAX_RATES}
          className="text-sm font-medium text-pen hover:underline disabled:cursor-not-allowed disabled:text-ink-muted disabled:no-underline"
        >
          Hinzufügen
        </button>
      </div>

      {error && <p className="text-xs text-stamp">{error}</p>}
      <p className="text-xs text-ink-muted">Bereits ausgestellte Belege behalten ihren Satz.</p>

      <input type="hidden" name="taxRates" value={JSON.stringify(rates)} />
    </div>
  );
}
