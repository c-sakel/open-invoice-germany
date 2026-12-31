"use client";

/** Ausgewaehlte Rechnungen als bezahlt markieren: zeigt vorher, welche mit welchem Betrag, danach das Ergebnis je Rechnung. */
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { markInvoicesPaidAction } from "@/app/actions/invoices";
import { inputCls } from "@/components/forms/fields";
import { RowPaymentDialog } from "@/components/list/RowPaymentDialog";
import { Button } from "@/components/ui/Button";
import type { BulkPaymentItem } from "@/domain/invoice/bulk-payment";
import { formatCents } from "@/lib/money";

export interface PayableInvoice {
  id: string;
  label: string;
  openCents: number;
  currency: string;
}

export interface BulkPayOptions {
  /** Rechnungen dieser Seite mit offenem Betrag. */
  payable: PayableInvoice[];
  methods: { code: string; name: string }[];
  defaultMethod: string;
  /** Heutiger Berliner Kalendertag. */
  today: string;
}

/** Summen je Waehrung, nie zusammengezaehlt. */
export function openTotals(list: readonly PayableInvoice[]): string {
  const sums = new Map<string, number>();
  for (const i of list) sums.set(i.currency, (sums.get(i.currency) ?? 0) + i.openCents);
  return [...sums].map(([currency, cents]) => formatCents(cents, currency)).join(" und ");
}

export function BulkPayDialog({ ids, options, onDone }: { ids: string[]; options: BulkPayOptions; onDone: () => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [paidOn, setPaidOn] = useState(options.today);
  const [method, setMethod] = useState(options.defaultMethod);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<BulkPaymentItem[] | null>(null);

  const chosen = options.payable.filter((p) => ids.includes(p.id));
  const without = ids.length - chosen.length;
  const n = chosen.length;

  /** Wird der Dialog waehrend der Anfrage geschlossen, trotzdem die Liste auffrischen. */
  const visible = useRef(false);

  function start() {
    visible.current = true;
    setItems(null);
    setError(null);
    setPaidOn(options.today);
    setOpen(true);
  }

  // Erst beim Schliessen auffrischen: Ohne Auswahl verschwindet die Leiste samt diesem Dialog und seinem Ergebnis.
  function finish() {
    onDone();
    router.refresh();
  }
  function close() {
    visible.current = false;
    setOpen(false);
    if (items) finish();
  }

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await markInvoicesPaidAction({ ids: chosen.map((c) => c.id), paidOn, method });
      if (r.ok) {
        setItems(r.items);
        if (!visible.current) finish();
      } else setError(r.error);
    } catch {
      setError("Keine Antwort vom Server. Bitte in der Liste nachsehen, was erfasst wurde.");
    } finally {
      setBusy(false);
    }
  }

  const done = items?.filter((i) => i.ok) ?? [];
  return (
    <>
      <Button variant="primary" size="sm" disabled={n === 0} title={n === 0 ? "Keine der ausgewählten Rechnungen ist offen." : undefined} onClick={start}>
        Als bezahlt markieren
      </Button>
      <RowPaymentDialog open={open} onClose={close} title={items ? "Ergebnis" : "Als bezahlt markieren"}>
        {items ? (
          <div className="space-y-3 text-sm">
            <p role="status" className="font-medium text-ink">
              {done.length} von {items.length} erledigt
            </p>
            <ul className="max-h-[50dvh] space-y-1 overflow-y-auto">
              {[...items.filter((i) => !i.ok), ...done].map((i) => (
                <li key={i.id}>
                  <span aria-hidden="true" className={i.ok ? "text-ledger" : "text-seal"}>
                    {i.ok ? "✓" : "–"}{" "}
                  </span>
                  <span className="font-medium text-ink">{options.payable.find((p) => p.id === i.id)?.label ?? i.number ?? "Rechnung"}</span>
                  {": "}
                  {i.text}
                  {i.ok ? <span className="tabular"> {formatCents(i.amountCents, i.currency)}</span> : null}
                </li>
              ))}
            </ul>
            <Button variant="primary" className="w-full" onClick={close}>
              Fertig
            </Button>
          </div>
        ) : (
          <form
            className="space-y-4 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <ul className="max-h-[35dvh] divide-y divide-rule overflow-y-auto border-y border-rule">
              {chosen.map((c) => (
                <li key={c.id} className="flex justify-between gap-3 py-1.5">
                  <span className="min-w-0 truncate text-ink">{c.label}</span>
                  <span className="tabular whitespace-nowrap">{formatCents(c.openCents, c.currency)}</span>
                </li>
              ))}
            </ul>
            <p className="text-ink">
              Zusammen <span className="tabular font-semibold">{openTotals(chosen)}</span>. Jede Rechnung bekommt eine eigene Zahlung über den offenen Betrag.
              {without > 0 ? ` ${without === 1 ? "Eine ausgewählte Rechnung ist" : `${without} ausgewählte Rechnungen sind`} nicht offen und ${without === 1 ? "bleibt" : "bleiben"} unverändert.` : ""}
            </p>
            <label className="flex flex-col gap-1">
              <span className="font-medium text-ink-soft">Bezahlt am</span>
              <input type="date" required max={options.today} className={`${inputCls} w-full min-w-0`} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-medium text-ink-soft">Zahlungsart</span>
              <select required className={`${inputCls} w-full min-w-0`} value={method} onChange={(e) => setMethod(e.target.value)}>
                {options.methods.map((m) => (
                  <option key={m.code} value={m.code}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-ink-muted">Kommt das Geld über den Bankabruf? Dann ordne es besser unter „Bank“ zu. Skonto oder Teilbeträge bitte an der einzelnen Rechnung erfassen.</p>
            {error ? (
              <p role="alert" className="text-stamp">
                {error}
              </p>
            ) : null}
            <Button variant="primary" type="submit" className="min-h-11 w-full" disabled={busy || n === 0}>
              {busy ? "Wird gespeichert …" : n === 1 ? "1 Rechnung als bezahlt markieren" : `${n} Rechnungen als bezahlt markieren`}
            </Button>
          </form>
        )}
      </RowPaymentDialog>
    </>
  );
}
