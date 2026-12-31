"use client";

/**
 * Rabatt und Aufschlag auf den ganzen Beleg, als zugeklappter Abschnitt ueber der Summe. Die Felder binden an
 * `documentDiscount*`/`documentCharge*` im Entwurf (BG-20/BG-21 der E-Rechnung) und stehen nur hier. Ein gesetzter Wert
 * oeffnet den Abschnitt (`sectionInfo`). Lieferscheine kennen keinen Belegrabatt, dort rendert der Editor ihn nicht.
 */
import type { DraftState, DraftAction } from "@/lib/editor/draft";
import { EditorField } from "../EditorField";
import { inputCls } from "@/components/forms/fields";
import { useEditorCurrencySymbol } from "../currency-context";
import { EditorSection } from "./EditorSection";

function set<K extends keyof DraftState>(dispatch: (action: DraftAction) => void, field: K, value: DraftState[K]) {
  dispatch({ type: "set", field, value } as DraftAction);
}

export function DocumentAdjustmentFields({ draft, dispatch }: { draft: DraftState; dispatch: (action: DraftAction) => void }) {
  const sym = useEditorCurrencySymbol();

  return (
    <EditorSection id="adjustments" draft={draft}>
      <div className="grid grid-cols-2 gap-4">
        <EditorField label="Rabatt %" hint="leer = Kundenvorgabe">
          {(id) => <input id={id} className={inputCls} value={draft.documentDiscountPercent} onChange={(e) => set(dispatch, "documentDiscountPercent", e.target.value)} />}
        </EditorField>
        <EditorField label={`Rabatt ${sym} (zusätzlich)`}>
          {(id) => <input id={id} className={inputCls} value={draft.documentDiscountAmount} onChange={(e) => set(dispatch, "documentDiscountAmount", e.target.value)} />}
        </EditorField>
        <EditorField label="Aufschlag %">
          {(id) => <input id={id} className={inputCls} value={draft.documentChargePercent} onChange={(e) => set(dispatch, "documentChargePercent", e.target.value)} />}
        </EditorField>
        <EditorField label={`Aufschlag ${sym} (zusätzlich)`}>
          {(id) => <input id={id} className={inputCls} value={draft.documentChargeAmount} onChange={(e) => set(dispatch, "documentChargeAmount", e.target.value)} />}
        </EditorField>
        <EditorField label="Grund für Aufschlag/Rabatt" hint="optional" className="col-span-2">
          {(id) => (
            <input
              id={id}
              className={inputCls}
              placeholder="z. B. Expresszuschlag"
              value={draft.documentChargeReason}
              onChange={(e) => set(dispatch, "documentChargeReason", e.target.value)}
            />
          )}
        </EditorField>
      </div>
    </EditorSection>
  );
}
