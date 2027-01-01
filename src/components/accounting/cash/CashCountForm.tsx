"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { countCashAction } from "@/app/actions/accounting-cash";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { formatCents } from "@/lib/money";
import { parseEuroInput } from "../accounting-ui";
import { cashFlowsFor, type CategoryOption } from "../bank-cash-ui";
import { AmountField, Field } from "./CashFields";

interface Props {
  cashBookId: string;
  categories: readonly CategoryOption[];
  today: string;
  initialKey: string;
  /** Buchbestand heute; die Differenz rechnet der Server am gewaehlten Tag. */
  bookBalanceCents: number;
  enabled: boolean;
  onDone: (text: string) => void;
  onCancel: () => void;
}

const COINS = [20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1] as const;

/** Naheliegende Gruende einer Differenz; jeder andere steht in der Liste darunter. */
const REASONS = {
  OUT: [
    { key: "SONSTIGER_AUFWAND", label: "Weiß ich nicht, das Geld fehlt einfach" },
    { key: "PRIVATENTNAHME", label: "Ich habe es privat herausgenommen" },
  ],
  IN: [
    { key: "SONSTIGE_ERTRAEGE", label: "Weiß ich nicht, es ist zu viel da" },
    { key: "PRIVATEINLAGE", label: "Ich habe es privat hineingelegt" },
  ],
} as const;

/** Kasse zaehlen: gezaehlter Bestand gegen den Buchbestand. Bei einer Differenz waehlt der Mensch den Grund, geraten wird nichts. */
export function CashCountForm({ cashBookId, categories, today, initialKey, bookBalanceCents, enabled, onDone, onCancel }: Props) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [date, setDate] = useState(today);
  const [counted, setCounted] = useState("");
  const [pieces, setPieces] = useState<Readonly<Record<number, string>>>({});
  const [category, setCategory] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const cents = parseEuroInput(counted);
  const diff = cents === null ? 0 : cents - bookBalanceCents;
  // An einem frueheren Tag kennt nur der Server den Buchbestand.
  const past = date !== today;
  const askReason = cents !== null && (past || diff !== 0);
  const flow = diff < 0 ? "OUT" : "IN";
  const reasons = past ? [...REASONS.OUT, ...REASONS.IN] : [...REASONS[flow]];
  const usable = categories.filter((c) => (past ? cashFlowsFor(c).length > 0 : cashFlowsFor(c).includes(flow)));
  const listed = reasons.filter((r) => usable.some((c) => c.key === r.key));

  function setPiece(value: number, count: string) {
    const next = { ...pieces, [value]: count.replace(/\D/g, "").slice(0, 5) };
    setPieces(next);
    const sum = COINS.reduce((s, c) => s + c * Number(next[c] ?? 0), 0);
    setCounted((sum / 100).toFixed(2).replace(".", ","));
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (cents === null) return setError("Bitte eintragen, wie viel Geld in der Kasse liegt.");
    if (!past && diff !== 0 && category === "") return setError("Bitte auswählen, woher der Unterschied kommt.");
    start(async () => {
      let r;
      try {
        r = await countCashAction({ cashBookId, date, countedCents: cents, idempotencyKey: initialKey, ...(askReason && category !== "" ? { differenceCategoryKey: category } : {}), ...(note.trim() !== "" ? { note: note.trim() } : {}) });
      } catch {
        return setError("Die Anfrage ist fehlgeschlagen. Bitte noch einmal auf Speichern klicken.");
      }
      if (!r.ok) return setError(r.error);
      router.refresh();
      onDone(
        r.data.differenceCents === 0
          ? `Kasse gezählt: ${formatCents(r.data.countedCents)}, stimmt genau.`
          : `Kasse gezählt: ${formatCents(r.data.countedCents)}. Der Unterschied von ${formatCents(r.data.differenceCents)} ist eingetragen.`,
      );
    });
  }

  return (
    <form onSubmit={submit} className="space-y-5" aria-label="Kasse zählen">
      <div className="grid gap-4 sm:grid-cols-2">
        <AmountField label="So viel Geld liegt in der Kasse" value={counted} onChange={setCounted} autoFocus />
        <Field label="Gezählt am Ende des Tages">
          <input type="date" value={date} max={today} required onChange={(e) => setDate(e.target.value)} className={`${inputCls} w-full min-w-0`} />
        </Field>
      </div>
      <details className="rounded-[var(--radius-control)] bg-well/60 p-4 text-sm">
        <summary className="cursor-pointer font-medium text-ink-soft">Scheine und Münzen einzeln zählen</summary>
        <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
          {COINS.map((c) => (
            <label key={c} className="flex items-center justify-between gap-2">
              <span className="whitespace-nowrap text-ink-soft">{c >= 100 ? `${c / 100} €` : `${c} Cent`}</span>
              <input inputMode="numeric" value={pieces[c] ?? ""} placeholder="0" autoComplete="off" onChange={(e) => setPiece(c, e.target.value)} className={`${inputCls} w-16 min-w-0 text-right`} />
            </label>
          ))}
        </div>
      </details>
      {cents !== null && !past ? (
        <p role="status" className={`rounded-md px-3 py-2 text-sm ${diff === 0 ? "bg-ledger-tint/12 text-ledger" : "bg-seal-tint/12 text-seal"}`}>
          {diff === 0 ? "Stimmt genau mit dem Kassenbuch überein." : `Laut Kassenbuch sind es ${formatCents(bookBalanceCents)}. ${diff < 0 ? `Es fehlen ${formatCents(-diff)}.` : `Es sind ${formatCents(diff)} zu viel.`}`}
        </p>
      ) : null}
      {askReason ? (
        <fieldset className="space-y-2 text-sm">
          <legend className="font-medium text-ink-soft">{past ? "Falls es an dem Tag nicht stimmt: woher kommt der Unterschied?" : "Woher kommt der Unterschied?"}</legend>
          {listed.map((r) => (
            <label key={r.key} className="flex min-h-9 items-center gap-2.5">
              <input type="radio" name="reason" className="size-5 accent-pen" checked={category === r.key} onChange={() => setCategory(r.key)} />
              {r.label}
            </label>
          ))}
          <label className="flex flex-col gap-1 pt-1">
            <span className="text-ink-muted">Etwas anderes</span>
            <select value={listed.some((r) => r.key === category) ? "" : category} onChange={(e) => setCategory(e.target.value)} className={`${inputCls} w-full min-w-0`}>
              <option value="">Bitte wählen</option>
              {usable.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <p className="text-ink-muted">Hast du nur einen Eintrag vergessen? Dann brich hier ab und trag ihn zuerst nach.</p>
        </fieldset>
      ) : null}
      <Field label="Bemerkung (wenn du willst)">
        <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} className={`${inputCls} w-full min-w-0`} />
      </Field>
      <ErrorBanner message={error ?? undefined} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={busy || !enabled}>
          {busy ? "Wird gespeichert …" : "Speichern"}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onCancel}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
