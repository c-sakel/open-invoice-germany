"use client";

import { useState } from "react";
import { searchIncomingAction } from "@/app/bankabgleich/accounting-actions";
import { Button } from "@/components/ui/Button";
import { foreignMoney } from "@/components/incoming/incoming-ui";
import { formatCents } from "@/lib/money";
import type { AssignableIncomingHit } from "@/domain/accounting/bank/suggest-debit";
import { incomingReasonLabel, type DebitSuggestionView } from "./bank-view";

export interface ReceiptChoice {
  incomingInvoiceId: string;
  target: "INCOMING_PAYMENT" | "INCOMING_PAID";
  openCents: number;
  /** Nur bei Vorschlaegen: Zahlbetrag und Skonto; bei einem Suchtreffer entscheidet der freie Betrag. */
  paymentCents?: number;
  skontoCents?: number;
  /** Beleg in Fremdwaehrung: Originalbetrag; `openCents` ist der Betrag in Euro zum Kurs des Belegs. */
  original?: { currency: string; grossCents: number };
}

interface Props {
  transactionId: string;
  currency: string;
  suggestions: readonly DebitSuggestionView[];
  value: string | undefined;
  /** Unterscheidet mehrere Zeilen einer Aufteilung. */
  name: string;
  onPick: (choice: ReceiptChoice) => void;
}

/** Beleg auswaehlen: passende zuerst, dazu die Suche nach Nummer, Lieferant oder Betrag. */
export function ReceiptPicker({ transactionId, currency, suggestions, value, name, onPick }: Props) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<AssignableIncomingHit[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  async function search() {
    setMessage(null);
    setHits([]);
    try {
      const r = await searchIncomingAction(transactionId, query);
      if (!r.ok) setMessage(r.error);
      else if (r.data.length === 0) setMessage("Kein offener Beleg gefunden.");
      else setHits(r.data);
    } catch {
      setMessage("Die Suche ist fehlgeschlagen.");
    }
  }

  const rows: Array<ReceiptChoice & { number: string | null; supplierName: string | null; hint: string }> = [
    ...suggestions.map((s) => ({ ...s, hint: s.reasons.map(incomingReasonLabel).join(", ") })),
    ...hits
      .filter((h) => !suggestions.some((s) => s.incomingInvoiceId === h.incomingInvoiceId))
      .map((h) => ({ incomingInvoiceId: h.incomingInvoiceId, target: h.target, openCents: h.openCents, number: h.number, supplierName: h.supplierName, hint: "", ...(h.original ? { original: h.original } : {}) })),
  ];

  return (
    <div className="space-y-2">
      {rows.length > 0 ? (
        <fieldset className="space-y-1">
          <legend className="sr-only">Beleg wählen</legend>
          {rows.map((r) => (
            <label key={r.incomingInvoiceId} className="flex cursor-pointer items-start gap-3 rounded-md border border-rule p-2 has-checked:border-pen has-checked:bg-pen-wash">
              <input type="radio" name={name} className="mt-1 accent-pen" checked={value === r.incomingInvoiceId} onChange={() => onPick(r)} />
              <span className="min-w-0 flex-1">
                <span className="flex justify-between gap-3 font-medium text-ink">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{r.supplierName ?? "Lieferant unbekannt"}</span>
                  <span className="shrink-0 tabular-nums">{formatCents(r.openCents, currency)}</span>
                </span>
                <span className="block text-xs text-ink-muted [overflow-wrap:anywhere]">{[r.number ?? "ohne Nummer", r.original ? foreignMoney(r.original.grossCents, r.original.currency) : "", r.hint].filter(Boolean).join(" · ")}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="flex gap-2">
        <input
          aria-label="Beleg suchen"
          placeholder="Nummer, Lieferant oder Betrag"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void search();
            }
          }}
          className="min-w-0 flex-1 rounded-md border border-rule-strong bg-paper px-2 py-1.5 text-sm"
        />
        <Button variant="secondary" size="sm" onClick={() => void search()}>
          Suchen
        </Button>
      </div>
      {message ? (
        <p role="status" className="text-xs text-ink-muted">
          {message}
        </p>
      ) : null}
    </div>
  );
}
