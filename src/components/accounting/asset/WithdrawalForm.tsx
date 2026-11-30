"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { bookWithdrawalAction } from "@/app/actions/accounting-asset";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import { dayLabel } from "../accounting-ui";
import { ACCOUNTING_DISCLAIMER, WITHDRAWAL_NOTICE, parseEuroInput, withdrawalTaxCents } from "./asset-ui";

interface Props {
  categories: readonly { key: string; name: string; rateBasisPoints: number | null }[];
  /** Berliner Tag `JJJJ-MM-TT` als Vorbelegung und Obergrenze. */
  today: string;
  initialKey: string;
  enabled: boolean;
}

/** Unentgeltliche Wertabgabe: Kategorie, Tag, Netto, Grund; die Vorschau zeigt Steuer und Bruttobetrag. */
export function WithdrawalForm({ categories, today, initialKey, enabled }: Props) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [key, setKey] = useState(initialKey);
  const [categoryKey, setCategoryKey] = useState(categories[0]?.key ?? "");
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const category = categories.find((c) => c.key === categoryKey);
  const net = parseEuroInput(amount);
  const tax = net !== null && net >= 1 ? withdrawalTaxCents(net, category?.rateBasisPoints ?? null) : null;

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    if (net === null || net < 1) return setError("Betrag: größer 0, z. B. 100,00.");
    start(async () => {
      let r;
      try {
        r = await bookWithdrawalAction({ categoryKey, date, netCents: net, reason, idempotencyKey: key });
      } catch {
        return setError("Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.");
      }
      if (!r.ok) return setError(r.error);
      setDone(r.data.replayed ? `Diese Wertabgabe war schon gebucht: Buchung ${r.data.number}.` : `Gebucht als ${r.data.number} am ${dayLabel(r.data.date)}, Privatentnahme ${formatCents(r.data.totalCents)}.`);
      setAmount("");
      setReason("");
      setKey(newUuid());
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="space-y-3" aria-label="Wertabgabe">
      <input type="hidden" name="idempotencyKey" value={key} />
      <p className="text-xs text-ink-muted">{ACCOUNTING_DISCLAIMER}</p>
      <p className="text-sm text-ink-soft">{WITHDRAWAL_NOTICE}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Kategorie</span>
          <select value={categoryKey} onChange={(e) => setCategoryKey(e.target.value)} className={inputCls}>
            {categories.map((c) => (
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
          <span className="text-xs text-ink-muted">Bemessungsgrundlage netto</span>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" className={`${inputCls} text-right`} />
        </label>
        <div className="flex flex-col gap-1 text-sm" aria-live="polite">
          <span className="text-xs text-ink-muted">Vorschau Steuer</span>
          <span className="tabular-nums">
            {net !== null && net >= 1 && tax !== null
              ? category?.rateBasisPoints != null
                ? `${formatCents(tax)} Umsatzsteuer (${category.rateBasisPoints / 100} %), zusammen ${formatCents(net + tax)}`
                : "Ohne Umsatzsteuer"
              : "–"}
          </span>
        </div>
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="text-xs text-ink-muted">Grund (10 bis 500 Zeichen)</span>
          <textarea value={reason} required minLength={10} maxLength={500} rows={2} onChange={(e) => setReason(e.target.value)} className={inputCls} />
        </label>
      </div>
      <ErrorBanner message={error ?? undefined} />
      {done && (
        <p role="status" className="text-sm text-seal">
          {done}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={busy || !enabled || categoryKey === "" || reason.trim().length < 10}>
        {busy ? "Bucht…" : "Wertabgabe buchen"}
      </Button>
    </form>
  );
}
