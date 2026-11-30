"use client";

import { useState, type FormEvent } from "react";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import { ownReceiptAction } from "@/app/bankabgleich/accounting-actions";
import type { OwnReceiptResultDto, TaxCodeOptionDto } from "./bank-accounting-core";

export interface OwnReceiptTarget {
  source: "BANK" | "CASH";
  /** Id der Zuordnung (BANK) bzw. des Kassenbucheintrags (CASH). */
  id: string;
  day: string;
  amountCents: number;
  counterparty: string | null;
  categoryKey: string;
}

interface Props {
  target: OwnReceiptTarget;
  /** Ausgabe-Kategorien der Firma. */
  categories: Array<{ key: string; name: string }>;
  taxCodes: TaxCodeOptionDto[];
  onDone: (result: OwnReceiptResultDto) => void;
  onCancel?: () => void;
}

/**
 * Eigenbeleg fuer eine Buchung ohne Beleg: ein PDF aus den Angaben (Tag, Betrag, Empfaenger, Grund), im Archiv abgelegt und
 * mit der Buchung verknuepft. Der Betrag ist der der Buchung (nicht aenderbar). Je Formular eine Idempotenz-Id: doppeltes
 * Absenden legt nur einen Beleg an.
 */
export function OwnReceiptForm({ target, categories, taxCodes, onDone, onCancel }: Props) {
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [date, setDate] = useState(target.day);
  const [payee, setPayee] = useState(target.counterparty ?? "");
  const [reason, setReason] = useState("");
  const [categoryKey, setCategoryKey] = useState(target.categoryKey);
  const [taxCode, setTaxCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amountCents = target.amountCents;
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && payee.trim().length > 0 && reason.trim().length >= 10 && categoryKey !== "" && amountCents > 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    const key = idempotencyKey !== "" ? idempotencyKey : newUuid();
    setIdempotencyKey(key);
    setBusy(true);
    setError(null);
    try {
      const r = await ownReceiptAction({
        date,
        amountCents,
        payee: payee.trim(),
        reason: reason.trim(),
        categoryKey,
        ...(taxCode ? { taxCode } : {}),
        ...(target.source === "BANK" ? { assignmentId: target.id } : { cashEntryId: target.id }),
        idempotencyKey: key,
      });
      if (r.ok) onDone(r.data);
      else {
        setIdempotencyKey(newUuid());
        setError(r.error);
      }
    } catch {
      setError("Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.");
    } finally {
      setBusy(false);
    }
  }

  const field = "w-full rounded-md border border-rule-strong bg-paper px-2 py-1 text-sm";
  return (
    <form onSubmit={(e) => void submit(e)} aria-label="Eigenbeleg erstellen" className="space-y-3 rounded-md border border-rule bg-paper p-3 text-sm">
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} readOnly />
      <p className="text-xs text-ink-muted">
        Ein Eigenbeleg ersetzt keinen Originalbeleg. Er hält fest, was bezahlt wurde und warum kein Beleg vorliegt, und wird dauerhaft archiviert.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block font-medium text-ink-soft">Datum der Ausgabe</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={field} />
        </label>
        <label className="block">
          <span className="mb-1 block font-medium text-ink-soft">Betrag (Brutto)</span>
          <input value={formatCents(amountCents)} readOnly aria-readonly="true" className={`${field} bg-well`} />
        </label>
        <label className="block">
          <span className="mb-1 block font-medium text-ink-soft">Empfänger</span>
          <input value={payee} maxLength={100} onChange={(e) => setPayee(e.target.value)} className={field} />
        </label>
        <label className="block">
          <span className="mb-1 block font-medium text-ink-soft">Kategorie</span>
          <select value={categoryKey} onChange={(e) => setCategoryKey(e.target.value)} className={field}>
            {categories.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block font-medium text-ink-soft">Steuerschlüssel</span>
          <select value={taxCode} onChange={(e) => setTaxCode(e.target.value)} className={field}>
            <option value="">Standard der Kategorie</option>
            {taxCodes
              .filter((t) => t.side === "IN")
              .map((t) => (
                <option key={t.code} value={t.code}>
                  {t.code} ({(t.rateBasisPoints / 100).toLocaleString("de-DE")} %)
                </option>
              ))}
          </select>
        </label>
      </div>
      <label className="block">
        <span className="mb-1 block font-medium text-ink-soft">Grund, warum kein Beleg vorliegt (mindestens 10 Zeichen)</span>
        <textarea value={reason} maxLength={500} rows={2} onChange={(e) => setReason(e.target.value)} className={field} />
      </label>
      {error && (
        <p role="alert" className="text-stamp">
          {error}
        </p>
      )}
      <div className="flex gap-3">
        <button type="submit" disabled={!valid || busy} className="rounded-md bg-pen px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-pen-strong disabled:opacity-50">
          {busy ? "Eigenbeleg wird erstellt…" : "Eigenbeleg erstellen und verknüpfen"}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="text-sm text-ink-muted hover:text-ink">
            Abbrechen
          </button>
        )}
      </div>
    </form>
  );
}
