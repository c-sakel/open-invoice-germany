"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { addCashEntryAction, loadCashReceiptAction } from "@/app/actions/accounting-cash";
import { CategoryPicker } from "@/components/accounting/CategoryPicker";
import { ReceiptUpload } from "@/components/bank/ReceiptUpload";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import { dayLabel, parseEuroInput } from "../accounting-ui";
import { categoriesForFlow, directionHasNoTax, type CashFlow, type CategoryOption } from "../bank-cash-ui";
import type { CashReceiptDto } from "../bank-cash-core";
import { AmountField, Field, TaxSelect } from "./CashFields";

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
  /** „Einnahme“ oder „Ausgabe“, vorher mit dem grossen Knopf gewaehlt. */
  flow: CashFlow;
  categories: readonly CategoryOption[];
  /** Berliner Tag `JJJJ-MM-TT` als Vorbelegung und Obergrenze des Datums. */
  today: string;
  /** Idempotenz-Id dieses Formularaufrufs (UUID); nach dem Buchen erzeugt das Formular eine neue. */
  initialKey: string;
  enabled: boolean;
  /** Belege, die zur Kasse passen (Auswahl optional). */
  receipts?: readonly ReceiptOption[];
  onDone?: (text: string) => void;
  onCancel?: () => void;
}

interface Part {
  key: number;
  categoryKey: string;
  taxCode: string;
  amount: string;
}

const MAX_PARTS = 10;
/** Ab diesem Betrag braucht ein Beleg eine Nummer (Kleinbetragsgrenze). */
const SMALL_RECEIPT_CENTS = 25_000;

/** Eintrag ins Kassenbuch: Betrag, wofuer, Kategorie, Steuersatz, Beleg; auf Wunsch auf mehrere Kategorien aufgeteilt. */
export function CashEntryForm({ cashBookId, flow, categories, today, initialKey, enabled, receipts = [], onDone, onCancel }: Props) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [key, setKey] = useState(initialKey);
  const options = categoriesForFlow(categories, flow);
  const [parts, setParts] = useState<Part[]>([{ key: 0, categoryKey: "", taxCode: "", amount: "" }]);
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [text, setText] = useState("");
  const [receiptId, setReceiptId] = useState("");
  const [uploaded, setUploaded] = useState<CashReceiptDto | null>(null);
  const [supplier, setSupplier] = useState("");
  const [number, setNumber] = useState("");
  const [error, setError] = useState<string | null>(null);

  const total = parseEuroInput(amount);
  const split = parts.length > 1;
  const spread = parts.reduce((sum, p) => sum + (parseEuroInput(p.amount) ?? 0), 0);
  const rest = (total ?? 0) - spread;
  const matching = receipts.filter((r) => r.direction === flow && total !== null && r.grossCents === total);
  const unread = uploaded !== null && uploaded.grossCents === null;
  const verb = flow === "IN" ? "Einnahme" : "Ausgabe";

  const change = (k: number, next: Partial<Part>) => setParts((list) => list.map((p) => (p.key === k ? { ...p, ...next } : p)));
  const hasTax = (categoryKey: string): boolean => {
    const c = options.find((o) => o.key === categoryKey);
    return c !== undefined && !directionHasNoTax(c.direction);
  };

  function addPart() {
    setParts((list) => {
      const nextKey = Math.max(...list.map((p) => p.key)) + 1;
      return [...list, { key: nextKey, categoryKey: "", taxCode: "", amount: "" }];
    });
  }

  function removePart(k: number) {
    setParts((list) => {
      const left = list.filter((p) => p.key !== k);
      return left.length === 1 ? left.map((p) => ({ ...p, amount: "" })) : left;
    });
  }

  async function received(id: string) {
    const r = await loadCashReceiptAction(id);
    if (!r.ok) return setError(r.error);
    if (r.data.booked) return setError("Dieser Beleg ist schon gebucht.");
    setError(null);
    setUploaded(r.data);
    setReceiptId(r.data.id);
    if (r.data.grossCents !== null && amount.trim() === "") setAmount((r.data.grossCents / 100).toFixed(2).replace(".", ","));
    if (r.data.supplierName !== null && text.trim() === "") setText(r.data.supplierName);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (total === null || total < 1) return setError("Bitte einen Betrag eintragen, zum Beispiel 12,50.");
    if (parts.some((p) => p.categoryKey === "")) return setError("Bitte eine Kategorie auswählen.");
    if (split && parts.some((p) => (parseEuroInput(p.amount) ?? 0) < 1)) return setError("Bitte bei jedem Teil einen Betrag eintragen.");
    if (split && rest !== 0) return setError(`Die Teile ergeben zusammen nicht ${formatCents(total)}.`);
    const taxOf = (p: Part) => (hasTax(p.categoryKey) && p.taxCode !== "" ? { taxCode: p.taxCode } : {});
    const chosen = uploaded !== null || matching.some((r) => r.id === receiptId) ? receiptId : "";
    const payload = {
      cashBookId,
      date,
      direction: flow,
      amountCents: total,
      text,
      idempotencyKey: key,
      ...(split ? { parts: parts.map((p) => ({ categoryKey: p.categoryKey, amountCents: parseEuroInput(p.amount) ?? 0, ...taxOf(p) })) } : { categoryKey: parts[0]!.categoryKey, ...taxOf(parts[0]!) }),
      ...(chosen !== "" ? { receiptId: chosen } : {}),
      ...(unread ? { receiptInfo: { supplierName: supplier.trim() || text, ...(number.trim() !== "" ? { number: number.trim() } : {}) } } : {}),
    };
    start(async () => {
      let r;
      try {
        r = await addCashEntryAction(payload);
      } catch {
        // Unklar, ob geschrieben wurde: gleicher Schluessel, der Server erkennt die Wiederholung.
        return setError("Die Anfrage ist fehlgeschlagen. Bitte noch einmal auf Eintragen klicken.");
      }
      if (!r.ok) return setError(r.error);
      setAmount("");
      setText("");
      setReceiptId("");
      setUploaded(null);
      setSupplier("");
      setNumber("");
      setParts([{ key: 0, categoryKey: "", taxCode: "", amount: "" }]);
      setKey(newUuid());
      router.refresh();
      const done = r.data.replayed ? `Dieser Eintrag war schon erfasst: Nr. ${r.data.seq}.` : `${verb} ${formatCents(total)} eingetragen, Nr. ${r.data.seq} am ${dayLabel(r.data.date)}.`;
      onDone?.(r.data.receiptProblem ? `${done} ${r.data.receiptProblem}` : done);
    });
  }

  return (
    <form onSubmit={submit} className="space-y-5" aria-label={`${verb} eintragen`}>
      <input type="hidden" name="idempotencyKey" value={key} />
      <div className="grid gap-4 sm:grid-cols-2">
        <AmountField value={amount} onChange={setAmount} autoFocus />
        <Field label="Tag">
          <input type="date" value={date} max={today} required onChange={(e) => setDate(e.target.value)} className={`${inputCls} w-full min-w-0`} />
        </Field>
        <Field label={flow === "IN" ? "Wofür hast du das Geld bekommen?" : "Wofür hast du das Geld ausgegeben?"} className="sm:col-span-2">
          <input value={text} required maxLength={200} placeholder={flow === "IN" ? "z. B. Reparatur Fahrrad, Kunde Muster" : "z. B. Schrauben im Baumarkt"} onChange={(e) => setText(e.target.value)} className={`${inputCls} w-full min-w-0`} />
        </Field>
      </div>

      {parts.map((p, i) => (
        <div key={p.key} role={split ? "group" : undefined} aria-label={split ? `Teil ${i + 1}` : undefined} className={split ? "space-y-3 rounded-[var(--radius-control)] bg-well/60 p-4" : ""}>
          {split ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-ink">Teil {i + 1}</span>
              <Button variant="quiet" size="sm" onClick={() => removePart(p.key)} aria-label={`Teil ${i + 1} entfernen`}>
                Entfernen
              </Button>
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className={`flex min-w-0 flex-col gap-1 text-sm ${split ? "sm:col-span-2" : ""}`}>
              <span className="font-medium text-ink-soft">Kategorie</span>
              <CategoryPicker value={p.categoryKey} categories={options} required onChange={(k) => change(p.key, { categoryKey: k, taxCode: "" })} />
            </div>
            {split ? (
              <Field label="Betrag dieses Teils">
                <input inputMode="decimal" value={p.amount} placeholder="0,00" autoComplete="off" onChange={(e) => change(p.key, { amount: e.target.value })} className={`${inputCls} w-full min-w-0 text-right tabular-nums`} />
              </Field>
            ) : null}
            {p.categoryKey === "" || hasTax(p.categoryKey) ? (
              <Field label="Steuersatz">
                <TaxSelect flow={flow} category={options.find((c) => c.key === p.categoryKey)} value={p.taxCode} onChange={(t) => change(p.key, { taxCode: t })} />
              </Field>
            ) : null}
          </div>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        {parts.length < MAX_PARTS ? (
          <Button variant="quiet" size="sm" onClick={addPart}>
            {split ? "Weiterer Teil" : "Auf mehrere Kategorien aufteilen"}
          </Button>
        ) : null}
        {split && total !== null ? (
          <span role="status" className={rest === 0 ? "text-ledger" : "text-seal"}>
            {rest === 0 ? "Alles verteilt." : rest > 0 ? `Noch ${formatCents(rest)} zu verteilen.` : `${formatCents(-rest)} zu viel verteilt.`}
          </span>
        ) : null}
      </div>

      <div className="space-y-3 border-t border-rule pt-4">
        <p className="text-sm font-medium text-ink-soft">Beleg</p>
        {uploaded ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-ledger-tint/12 px-3 py-2 text-sm text-ledger">
            <span>Beleg angehängt{uploaded.supplierName ? `: ${uploaded.supplierName}` : ""}</span>
            <Button
              variant="quiet"
              size="sm"
              onClick={() => {
                setUploaded(null);
                setReceiptId("");
              }}
            >
              Ohne Beleg
            </Button>
          </div>
        ) : (
          <ReceiptUpload creditNote={flow === "IN"} disabled={busy || !enabled} onUploaded={received} />
        )}
        {unread ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Geschäft oder Empfänger" hint="Steht oben auf dem Beleg.">
              <input value={supplier} maxLength={200} onChange={(e) => setSupplier(e.target.value)} className={`${inputCls} w-full min-w-0`} />
            </Field>
            {(total ?? 0) > SMALL_RECEIPT_CENTS || flow === "IN" ? (
              <Field label="Nummer auf dem Beleg">
                <input value={number} maxLength={100} onChange={(e) => setNumber(e.target.value)} className={`${inputCls} w-full min-w-0`} />
              </Field>
            ) : null}
          </div>
        ) : null}
        {!uploaded && matching.length > 0 ? (
          <Field label="Oder ein vorhandener Beleg mit diesem Betrag">
            <select value={receiptId} onChange={(e) => setReceiptId(e.target.value)} className={`${inputCls} w-full min-w-0`}>
              <option value="">Ohne Beleg</option>
              {matching.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
      </div>

      <ErrorBanner message={error ?? undefined} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" className="max-sm:flex-1" disabled={busy || !enabled || text.trim() === ""}>
          {busy ? "Wird eingetragen …" : "Eintragen"}
        </Button>
        {onCancel ? (
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            Abbrechen
          </Button>
        ) : null}
      </div>
    </form>
  );
}
