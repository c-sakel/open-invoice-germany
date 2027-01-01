"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { addCashEntryAction } from "@/app/actions/accounting-cash";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { formatCents } from "@/lib/money";
import { dayLabel, parseEuroInput } from "../accounting-ui";
import type { CashFlow } from "../bank-cash-ui";
import { AmountField, Field } from "./CashFields";

/** Geld zur Bank bringen (`OUT`) oder von der Bank holen (`IN`): keine Einnahme und keine Ausgabe, nur eine Umbuchung. */
export function CashTransferForm({ cashBookId, flow, today, initialKey, enabled, onDone, onCancel }: { cashBookId: string; flow: CashFlow; today: string; initialKey: string; enabled: boolean; onDone: (text: string) => void; onCancel: () => void }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const label = flow === "OUT" ? "Geld zur Bank gebracht" : "Geld von der Bank geholt";

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const cents = parseEuroInput(amount);
    if (cents === null || cents < 1) return setError("Bitte einen Betrag eintragen, zum Beispiel 200,00.");
    start(async () => {
      let r;
      try {
        r = await addCashEntryAction({ cashBookId, date, direction: flow, amountCents: cents, categoryKey: "UMBUCHUNG", text: label, idempotencyKey: initialKey });
      } catch {
        return setError("Die Anfrage ist fehlgeschlagen. Bitte noch einmal auf Eintragen klicken.");
      }
      if (!r.ok) return setError(r.error);
      router.refresh();
      onDone(`${label}: ${formatCents(cents)}, Nr. ${r.data.seq} am ${dayLabel(r.data.date)}.`);
    });
  }

  return (
    <form onSubmit={submit} className="space-y-5" aria-label={label}>
      <div className="grid gap-4 sm:grid-cols-2">
        <AmountField value={amount} onChange={setAmount} autoFocus />
        <Field label="Tag">
          <input type="date" value={date} max={today} required onChange={(e) => setDate(e.target.value)} className={`${inputCls} w-full min-w-0`} />
        </Field>
      </div>
      <p className="text-sm text-ink-soft">Auf dem Kontoauszug erscheint dieselbe Bewegung noch einmal. Wähl dort die Kategorie „Umbuchung“, nicht noch einmal die Kasse.</p>
      <ErrorBanner message={error ?? undefined} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={busy || !enabled}>
          {busy ? "Wird eingetragen …" : "Eintragen"}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onCancel}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
