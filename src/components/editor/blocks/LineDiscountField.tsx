"use client";

/**
 * Rabatt-Feld fuer `LineRow` (Phase 11c, Task 5): EIN Eingabefeld mit %/€-Umschalter
 * statt zweier separater Felder (Brief) — bindet je nach `mode` an
 * `discountPercent`/`discountAmount`. Beide Werte koennen laut `computeLineNet`
 * (`@/lib/pricing/line`, Beispielrechnung dort) gleichzeitig wirken (Prozentrabatt UND
 * ein zusaetzlicher Festbetrag) — der aktuell NICHT gezeigte Wert bleibt im Draft
 * erhalten und wird nur als kleiner Hinweis angezeigt statt stillschweigend verdeckt
 * (sonst koennte ein Nutzer einen bereits bestehenden zweiten Rabattwert unbemerkt
 * "vergessen").
 *
 * Task-5-Fix 3: der anfaengliche %/€-Modus (und der "versteckter Wert"-Hinweis) werden
 * ueber die geklemmten Parse-Helfer (`centsOrZero`/`permilleOrZero`, `@/lib/editor/
 * parse.ts`) entschieden statt ueber einen rohen String-Vergleich mit `"0"` — ein
 * echter Nullwert kommt z. B. nach `draftFromInvoice`/`roundTrip` als `"0,00"`
 * (`fromCents`) bzw. `"0,0"` (`fromPermille`) an, nie als literales `"0"`.
 */
import { useState } from "react";
import type { DraftLine, DraftAction } from "@/lib/editor/draft";
import { inputDenseCls } from "@/components/forms/fields";
import { centsOrZero, permilleOrZero } from "@/lib/editor/parse";
import { useEditorCurrencySymbol } from "../currency-context";

/** Reine Heuristik, exportiert fuer den Unit-Test (test/unit/editor-discount-mode.test.ts). */
export function initialDiscountMode(line: Pick<DraftLine, "discountPercent" | "discountAmount">): "percent" | "amount" {
  return centsOrZero(line.discountAmount) > 0 && permilleOrZero(line.discountPercent) === 0 ? "amount" : "percent";
}

export function LineDiscountField({ line, dispatch }: { line: DraftLine; dispatch: (a: DraftAction) => void }) {
  const sym = useEditorCurrencySymbol();
  const [mode, setMode] = useState<"percent" | "amount">(() => initialDiscountMode(line));
  const value = mode === "percent" ? line.discountPercent : line.discountAmount;
  const hidden = mode === "percent" ? line.discountAmount : line.discountPercent;
  const hiddenIsSet = mode === "percent" ? centsOrZero(hidden) > 0 : permilleOrZero(hidden) > 0;
  const hiddenHint = hiddenIsSet ? `+ ${hidden} ${mode === "percent" ? sym : "%"}` : null;

  return (
    <div>
      <div className="flex items-center gap-1">
        <input
          className={`${inputDenseCls} min-h-10 w-full min-w-0 flex-1`}
          value={value}
          aria-label={mode === "percent" ? "Rabatt in Prozent" : `Rabatt in ${sym}`}
          onChange={(e) =>
            dispatch({
              type: "setLine",
              key: line.key,
              patch: mode === "percent" ? { discountPercent: e.target.value } : { discountAmount: e.target.value },
            })
          }
        />
        <button
          type="button"
          onClick={() => setMode((m) => (m === "percent" ? "amount" : "percent"))}
          title={`Rabatt-Art wechseln (% / ${sym})`}
          className="min-h-10 shrink-0 rounded bg-sheet shadow-card ring-1 ring-inset ring-rule px-1.5 py-1 text-xs text-ink-muted hover:bg-paper"
        >
          {mode === "percent" ? "%" : sym}
        </button>
      </div>
      {hiddenHint && <div className="mt-0.5 text-[0.6875rem] text-ink-muted">{hiddenHint}</div>}
    </div>
  );
}
