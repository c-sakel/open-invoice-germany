"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { addCashEntryAction } from "@/app/actions/accounting-cash";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { newUuid } from "@/lib/uuid";
import { TAX_CODE_LABEL, dayLabel, parseEuroInput, taxCodesForFlow } from "../accounting-ui";
import { categoriesForFlow, directionHasNoTax, type CashFlow, type CategoryOption } from "../bank-cash-ui";
import { CASH_BOOK_NOTICE } from "@/domain/accounting/cash/texts";

export interface ReceiptOption {
  id: string;
  /** Anzeige: Nummer, Lieferant. */
  label: string;
  grossCents: number;
  /** Richtung, zu der der Beleg passt (Gutschrift = Einnahme). */
  direction: CashFlow;
}

interface Props {
  cashBookId: string;
  categories: readonly CategoryOption[];
  /** Berliner Tag `JJJJ-MM-TT` als Vorbelegung und Obergrenze des Datums. */
  today: string;
  /** Idempotenz-Id dieses Formularaufrufs (UUID, serverseitig erzeugt); nach dem Buchen erzeugt das Formular eine neue. */
  initialKey: string;
  enabled: boolean;
  /** Belege, die zur Kasse passen (Auswahl optional). */
  receipts?: readonly ReceiptOption[];
}

/** Eintrag ins Kassenbuch: Richtung, Kategorie nach Richtung, Betrag, Beleg; Steuerschluessel nur bei steuerpflichtigen Kategorien. */
export function CashEntryForm({ cashBookId, categories, today, initialKey, enabled, receipts = [] }: Props) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [key, setKey] = useState(initialKey);
  const [flow, setFlow] = useState<CashFlow>("OUT");
  const options = categoriesForFlow(categories, flow);
  const [categoryKey, setCategoryKey] = useState(categoriesForFlow(categories, "OUT")[0]?.key ?? "");
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [text, setText] = useState("");
  const [taxCode, setTaxCode] = useState("");
  const [receiptId, setReceiptId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const enteredCents = parseEuroInput(amount);
  const matching = receipts.filter((r) => r.direction === flow && enteredCents !== null && r.grossCents === enteredCents);
  const category = options.find((c) => c.key === categoryKey);
  const showTax = category !== undefined && !directionHasNoTax(category.direction);

  function pickFlow(next: CashFlow) {
    setFlow(next);
    setCategoryKey(categoriesForFlow(categories, next)[0]?.key ?? "");
    setTaxCode("");
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    const cents = parseEuroInput(amount);
    if (cents === null || cents < 1) return setError("Betrag: größer 0, z. B. 12,50.");
    const payload = {
      cashBookId,
      date,
      direction: flow,
      amountCents: cents,
      categoryKey,
      text,
      idempotencyKey: key,
      ...(showTax && taxCode !== "" ? { taxCode } : {}),
      ...(receiptId !== "" && matching.some((r) => r.id === receiptId) ? { receiptId } : {}),
    };
    start(async () => {
      let r;
      try {
        r = await addCashEntryAction(payload);
      } catch {
        // Unklar, ob geschrieben wurde: gleicher Schluessel, der Server erkennt die Wiederholung.
        return setError("Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.");
      }
      if (!r.ok) return setError(r.error);
      setDone(r.data.replayed ? `Dieser Eintrag war schon erfasst: Nr. ${r.data.seq}.` : `Eingetragen als Nr. ${r.data.seq} am ${dayLabel(r.data.date)}.`);
      setAmount("");
      setText("");
      setReceiptId("");
      setKey(newUuid());
      router.refresh();
    });
  }

  const off = busy || !enabled;

  return (
    <form onSubmit={submit} className="space-y-3" aria-label="Kasseneintrag">
      <input type="hidden" name="idempotencyKey" value={key} />
      <p className="text-xs text-ink-muted">{CASH_BOOK_NOTICE}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Richtung</span>
          <select value={flow} onChange={(e) => pickFlow(e.target.value === "IN" ? "IN" : "OUT")} className={inputCls}>
            <option value="OUT">Ausgabe (Geld geht aus der Kasse)</option>
            <option value="IN">Einnahme (Geld kommt in die Kasse)</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Kategorie</span>
          <select value={categoryKey} onChange={(e) => { setCategoryKey(e.target.value); setTaxCode(""); }} className={inputCls}>
            {options.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Tag</span>
          <input type="date" value={date} max={today} required onChange={(e) => setDate(e.target.value)} className={inputCls} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Bruttobetrag</span>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" className={`${inputCls} text-right`} />
        </label>
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="text-xs text-ink-muted">Text</span>
          <input value={text} required maxLength={200} onChange={(e) => setText(e.target.value)} className={inputCls} />
        </label>
        {showTax && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Steuerschlüssel</span>
            <select value={taxCode} onChange={(e) => setTaxCode(e.target.value)} className={inputCls}>
              <option value="">{category?.defaultTaxCode ? `Standard der Kategorie (${category.defaultTaxCode})` : "Standard der Kategorie"}</option>
              {taxCodesForFlow(flow).map((t) => (
                <option key={t.code} value={t.code}>
                  {TAX_CODE_LABEL[t.code]}
                </option>
              ))}
            </select>
          </label>
        )}
        {receipts.length > 0 && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Beleg (optional; nur Belege mit gleichem Bruttobetrag und passender Richtung)</span>
            <select value={receiptId} onChange={(e) => setReceiptId(e.target.value)} className={inputCls}>
              <option value="">Ohne Beleg</option>
              {matching.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <ErrorBanner message={error ?? undefined} />
      {done && (
        <p role="status" className="text-sm text-seal">
          {done}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={off || text.trim() === "" || categoryKey === ""}>
        {busy ? "Trägt ein…" : "Eintragen"}
      </Button>
    </form>
  );
}
