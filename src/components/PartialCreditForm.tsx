"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatCents } from "@/lib/money";
import { formatTaxPercent } from "@/lib/tax-rate";
import { creditLineFromItem, creditLinePayload, creditLineValid, creditTotals, withQuantity, type CreditAdjustments, type CreditLineState } from "@/lib/editor/credit-lines";
import { UnitSelect } from "@/components/editor/blocks/UnitSelect";

export function PartialCreditForm({
  invoiceId,
  items,
  adjustments,
  rest,
  remainingCents,
  openCents,
  currency,
  fxRateMissing = false,
}: {
  invoiceId: string;
  /** Noch gutschreibbarer Restbetrag (brutto) dieser Rechnung (Obergrenze der Teilgutschriften). */
  remainingCents: number;
  /** Aktuell offener Rest der Rechnung (brutto) — wird zuerst mit der Gutschrift verrechnet. */
  openCents: number;
  currency: string;
  /** Fremdwaehrungs-Altbeleg ohne Kurs-Snapshot: Kursfeld anbieten. */
  fxRateMissing?: boolean;
  /** Positionen der Rechnung (ohne Ueberschriften und Texte). */
  items: Parameters<typeof creditLineFromItem>[0][];
  /** Belegrabatt und -aufschlag der Rechnung: wirken anteilig auch auf die Gutschrift. */
  adjustments: CreditAdjustments;
  /** Betraege der Rechnung und bisherige Gutschriften: die Vorschau rechnet damit wie beim Speichern. */
  rest: NonNullable<Parameters<typeof creditTotals>[2]>;
}) {
  const router = useRouter();
  // Gutschreiben laesst sich nur, was die Rechnung ausweist: ihre Steuersaetze samt Kategorie.
  const taxOptions = [...new Map(items.map((l) => [`${l.taxCategory}:${l.taxRate}`, l])).entries()].map(([key, l]) => ({
    key,
    taxRate: l.taxRate,
    taxCategory: l.taxCategory,
    label: l.taxCategory === "S" ? formatTaxPercent(l.taxRate) : `${formatTaxPercent(l.taxRate)} (${l.taxCategory})`,
  }));
  const emptyLine = (): CreditLineState => ({
    description: "", quantity: "1", unit: "C62", price: "0", discountPercent: "0", discountAmount: "0", taxRate: taxOptions[0]?.taxRate ?? 0, taxCategory: taxOptions[0]?.taxCategory ?? "S",
  });
  const [lines, setLines] = useState<CreditLineState[]>(() => (items.length ? items.map(creditLineFromItem) : [emptyLine()]));
  const showDiscounts = items.some((l) => l.discountPermille > 0 || l.discountCents > 0);
  const hasAdjustments = adjustments.discountPermille > 0 || adjustments.discountCents > 0 || adjustments.chargePermille > 0 || adjustments.chargeCents > 0;
  const [notes, setNotes] = useState("");
  const [fxRate, setFxRate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: string; number: string; offsetCents: number; refundDueCents: number } | null>(null);

  const totals = creditTotals(lines, adjustments, rest);

  function patchLine(i: number, patch: Partial<CreditLineState>) {
    setLines((ls) => ls.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    if (!lines.every(creditLineValid)) {
      setError("Preis, Menge oder Rabatt nicht lesbar – bitte z. B. 1.234,56 oder 1234.56 eingeben (Preis höchstens 5, Menge höchstens 3 Nachkommastellen, Rabatt 0 bis 100 %).");
      setBusy(false);
      return;
    }
    const body = {
      notes: notes || undefined,
      fxOverrideRate: fxRateMissing && fxRate.trim() ? fxRate.trim() : undefined,
      lines: lines.map(creditLinePayload),
    };
    const res = await fetch(`/api/invoices/${invoiceId}/credit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      setError(j.error ?? "Teilgutschrift fehlgeschlagen.");
      setBusy(false);
      return;
    }
    const j = (await res.json()) as { creditNoteId: string; creditNoteNumber: string; offsetCents: number; refundDueCents: number };
    setBusy(false);
    setDone({ id: j.creditNoteId, number: j.creditNoteNumber, offsetCents: j.offsetCents, refundDueCents: j.refundDueCents });
    router.refresh();
  }

  const input = "rounded-md border border-rule-strong px-3 py-2 text-sm focus:border-pen";

  if (done) {
    return (
      <div className="space-y-3 rounded-lg border border-ledger/30 bg-ledger/10 p-5 text-sm text-ledger">
        <p className="font-semibold">Teilgutschrift {done.number} erstellt.</p>
        {done.offsetCents > 0 && <p>{formatCents(done.offsetCents, currency)} wurden mit dem offenen Rest der Rechnung verrechnet.</p>}
        {done.refundDueCents > 0 && <p>Erstattung fällig: {formatCents(done.refundDueCents, currency)} (bereits bezahlter Anteil).</p>}
        <Link href={`/rechnungen/${done.id}`} className="inline-block font-medium text-pen hover:underline">
          Zur Gutschrift →
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      {error && <div className="rounded-md border border-stamp/30 bg-stamp/10 p-3 text-sm text-stamp">{error}</div>}
      <p className="text-sm text-ink-muted">
        Gib die zu erstattenden Positionen/Beträge an (positiv). Entferne oder kürze, was nicht gutgeschrieben werden soll. Die Original-Rechnung bleibt erhalten.
      </p>
      <div className="rounded-md border border-rule bg-paper p-3 text-sm text-ink-soft">
        Noch gutschreibbar: <strong>{formatCents(remainingCents, currency)}</strong> (brutto). Die Gutschrift mindert zuerst den offenen Rest
        ({formatCents(Math.max(openCents, 0), currency)}); ein darüber hinausgehender Betrag ist zu erstatten.
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-ink">Gutschrift-Positionen</h2>
          <button type="button" onClick={() => setLines((ls) => [...ls, emptyLine()])} className="text-sm font-medium text-pen hover:underline">
            + Position
          </button>
        </div>
        {lines.map((line, i) => (
          <div key={i} className="grid grid-cols-12 gap-2 rounded-[var(--radius-card)] border border-rule bg-sheet p-3">
            <input className={`${input} col-span-12 sm:col-span-5`} placeholder="Beschreibung" value={line.description} onChange={(e) => patchLine(i, { description: e.target.value })} required />
            <input className={`${input} col-span-4 sm:col-span-2`} placeholder="Menge" value={line.quantity} onChange={(e) => patchLine(i, withQuantity(line, e.target.value, items.find((o) => o.id === line.sourceLineId)))} />
            <div className="col-span-3 sm:col-span-1">
              <UnitSelect value={line.unit} onChange={(unit) => patchLine(i, { unit })} />
            </div>
            <input className={`${input} col-span-5 sm:col-span-2`} placeholder="Preis netto €" value={line.price} onChange={(e) => patchLine(i, { price: e.target.value })} />
            <select
              className={`${input} col-span-8 sm:col-span-1`}
              aria-label="Steuersatz"
              value={`${line.taxCategory}:${line.taxRate}`}
              onChange={(e) => {
                const o = taxOptions.find((t) => t.key === e.target.value);
                if (o) patchLine(i, { taxRate: o.taxRate, taxCategory: o.taxCategory });
              }}
            >
              {taxOptions.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => setLines((ls) => ls.filter((_, idx) => idx !== i))} className="col-span-4 text-sm text-stamp hover:underline sm:col-span-1" disabled={lines.length === 1}>
              ✕
            </button>
            {showDiscounts && (
              <>
                <label className="col-span-6 flex items-center gap-2 text-sm text-ink-muted sm:col-span-3">
                  Rabatt %
                  <input className={`${input} w-full`} inputMode="decimal" value={line.discountPercent} onChange={(e) => patchLine(i, { discountPercent: e.target.value })} />
                </label>
                <label className="col-span-6 flex items-center gap-2 text-sm text-ink-muted sm:col-span-3">
                  Rabatt fest
                  <input className={`${input} w-full`} inputMode="decimal" value={line.discountAmount} onChange={(e) => patchLine(i, { discountAmount: e.target.value })} />
                </label>
              </>
            )}
          </div>
        ))}
      </div>

      {fxRateMissing && (
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink-soft">Kurs (Altbeleg ohne Kurs)</span>
          <input className={input} inputMode="decimal" value={fxRate} onChange={(e) => setFxRate(e.target.value)} placeholder={`${currency} je 1 EUR, z. B. 1,25`} />
          <span className="text-xs text-ink-muted">Dieser Beleg trägt keinen Wechselkurs. Ohne Tabellenkurs für den Leistungsmonat bitte den Kurs eintragen (§ 16 Abs. 6 UStG).</span>
        </label>
      )}

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">Grund / Notiz</span>
        <textarea className={input} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="z. B. Rückgabe Position 2" />
      </label>

      <div className="flex items-center justify-between border-t border-rule pt-4">
        <span className="text-sm text-ink-muted">
          Gutschrift: <span className="tabular font-medium text-ink">{totals ? formatCents(totals.grossCents, currency) : "–"}</span> brutto
          {totals && ` (netto ${formatCents(totals.netCents, currency)})`}
          {hasAdjustments && " · Rabatt und Aufschlag des Belegs sind anteilig eingerechnet"}
        </span>
        <button type="submit" disabled={busy} className="rounded-md bg-stamp px-5 py-2.5 text-sm font-medium text-on-accent hover:bg-stamp disabled:opacity-60">
          {busy ? "…" : "Teilgutschrift erstellen"}
        </button>
      </div>
    </form>
  );
}
