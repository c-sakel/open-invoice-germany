"use client";

/**
 * Zahlungsziel einer Rechnung: Tage und Faelligkeitsdatum, beide zeigen denselben Wert (`draft.dueDate`).
 *
 * Bei Neuanlage steht der Vorschlag schon da: dieselbe Reihenfolge wie auf dem Server (`resolveDueDays`: Kunde,
 * Zahlungsart, Einstellung, sonst 14 Tage). Der Vorschlag gilt nicht als Eingabe
 * (`dueDateTouched` bleibt aus), gespeichert wird er weiterhin vom Server.
 */
import { useEffect } from "react";
import { berlinDateKey } from "@/lib/berlin-time";
import { dueDateFromDays, dueDaysFrom, resolveDueDays, type DraftAction, type DraftState } from "@/lib/editor/draft";
import { inputCls } from "@/components/forms/fields";
import { EditorField } from "../EditorField";
import type { PaymentMethodOption } from "./MetaBlock";
import type { RecipientCustomerOption } from "./RecipientBlock";

export function PaymentTermField({
  isEdit,
  draft,
  dispatch,
  customers = [],
  paymentMethods = [],
  invoiceDueDays,
}: {
  isEdit: boolean;
  draft: DraftState;
  dispatch: (action: DraftAction) => void;
  customers?: RecipientCustomerOption[];
  paymentMethods?: PaymentMethodOption[];
  /** `DocumentSettings.invoiceDueDays`, dritte Stufe der Vorschlagskette. */
  invoiceDueDays?: number;
}) {
  const method = paymentMethods.find((m) => m.id === draft.paymentMethodId);
  const customer = customers.find((c) => c.id === draft.customerId);
  // Leeres Rechnungsdatum heisst "heute", wie beim Speichern (`prepareDraftInvoice`).
  const issueRef = draft.issueDate || berlinDateKey(new Date());

  // Solange niemand das Zahlungsziel selbst gesetzt hat, folgt der Vorschlag Kunde und Zahlungsart.
  const suggested = resolveDueDays(customer?.defaultPaymentTermsDays, method?.paymentTermsDays, invoiceDueDays);
  const suggestedDate = isEdit ? "" : dueDateFromDays(issueRef, String(suggested));
  useEffect(() => {
    if (suggestedDate) dispatch({ type: "suggestDueDate", value: suggestedDate });
  }, [suggestedDate, dispatch]);

  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3">
      <EditorField label="Zahlungsziel">
        {(id) => (
          <span className="flex items-center gap-1.5">
            <input
              id={id}
              type="number"
              min={0}
              max={365}
              inputMode="numeric"
              aria-label="Zahlungsziel in Tagen"
              className={`${inputCls} w-full min-w-0 px-2 text-right`}
              value={dueDaysFrom(issueRef, draft.dueDate)}
              onChange={(e) => dispatch({ type: "set", field: "dueDate", value: dueDateFromDays(issueRef, e.target.value) })}
            />
            <span className="text-ink-muted">Tage</span>
          </span>
        )}
      </EditorField>
      <EditorField label="Fällig am">
        {(id) => (
          <input
            id={id}
            type="date"
            className={`${inputCls} w-full min-w-0`}
            value={draft.dueDate}
            onChange={(e) => dispatch({ type: "set", field: "dueDate", value: e.target.value })}
          />
        )}
      </EditorField>
    </div>
  );
}
