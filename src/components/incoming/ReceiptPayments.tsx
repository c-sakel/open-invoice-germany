"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { bookWithPaymentAction } from "@/app/actions/accounting-incoming";
import { dayLabel } from "@/components/accounting/accounting-ui";
import { incomingReasonLabel } from "@/components/bank/bank-view";
import { Button } from "@/components/ui/Button";
import type { ReceiptPaymentMatch } from "@/domain/accounting/bank/receipt-payment";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import type { AllocationSaveInput } from "@/schemas/accounting-incoming";
import type { BookDto, ReceiptPaymentsDto, UiResult, WantedPaymentDto } from "./incoming-accounting-core";

/** „12.03.2026, 119,00 €, Muster GmbH“, bei Fremdwaehrung dazu „0,54 € Kursdifferenz“ */
export const paymentLabel = (p: { day: string; amountCents: number; counterpartyName: string | null; fxDifferenceCents?: number }): string =>
  [dayLabel(p.day), formatCents(p.amountCents), p.counterpartyName, p.fxDifferenceCents ? `${formatCents(Math.abs(p.fxDifferenceCents))} Kursdifferenz` : null].filter(Boolean).join(", ");

const NO_ANSWER = "Keine Antwort vom Server. Bitte die Seite neu laden und nachsehen, ob Beleg und Zahlung gebucht wurden.";

/**
 * Beleg und Bankzahlung in einem Aufruf buchen. Nach einer Ablehnung gibt es eine neue Idempotenz-Id; ohne Antwort bleibt
 * sie, damit ein zweiter Versuch nicht doppelt bucht.
 */
export function useBookWithPayment(id: string): (payment: ReceiptPaymentMatch, allocation?: AllocationSaveInput) => Promise<UiResult<BookDto>> {
  const key = useRef<string | null>(null);
  return async (payment, allocation) => {
    key.current ??= newUuid();
    try {
      const r = await bookWithPaymentAction(id, {
        transactionId: payment.transactionId,
        amountCents: payment.amountCents,
        skontoCents: payment.skontoCents,
        ...(payment.fxDifferenceCents === undefined ? {} : { fxSettled: true }),
        expectedAllocatedCents: payment.allocatedCents,
        idempotencyKey: key.current,
        ...(allocation === undefined ? {} : { allocation }),
      });
      if (!r.ok) key.current = null;
      return r;
    } catch {
      return { ok: false, error: NO_ANSWER };
    }
  };
}

interface ChoiceProps {
  matches: readonly ReceiptPaymentMatch[];
  value: string | null;
  onChange: (transactionId: string | null) => void;
  disabled?: boolean;
  /** Antwort „keine davon“; ohne sie ist eine Zahlung zu waehlen. */
  noneLabel?: string;
}

/** Passende Bankzahlungen zur Auswahl. */
export function ReceiptPaymentChoice({ matches, value, onChange, disabled, noneLabel }: ChoiceProps) {
  const name = useId();
  const option = "flex cursor-pointer items-start gap-3 rounded-md border border-rule bg-sheet p-2 has-checked:border-pen";
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2 rounded-md bg-pen-wash p-3">
      <legend className="float-left mb-2 w-full font-medium text-ink">{matches.length === 1 ? "Passende Bankzahlung gefunden" : "Mehrere Bankzahlungen passen. Welche gehört zu diesem Beleg?"}</legend>
      {matches.map((m) => (
        <label key={m.transactionId} className={`${option} clear-both`}>
          <input type="radio" name={name} className="mt-0.5 size-4 shrink-0 accent-pen" checked={value === m.transactionId} onChange={() => onChange(m.transactionId)} />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="block font-medium text-ink">{paymentLabel(m)}</span>
            {m.skontoCents > 0 ? <span className="block text-ink-soft">mit {formatCents(m.skontoCents)} Skonto</span> : null}
            <span className="block text-xs text-ink-muted">
              {m.reasons.map(incomingReasonLabel).join(", ")}
              {m.remittance ? ` · ${m.remittance}` : ""}
            </span>
          </span>
        </label>
      ))}
      {noneLabel ? (
        <label className={option}>
          <input type="radio" name={name} className="mt-0.5 size-4 shrink-0 accent-pen" checked={value === null} onChange={() => onChange(null)} />
          <span className="text-ink-soft">{noneLabel}</span>
        </label>
      ) : null}
    </fieldset>
  );
}

/** Die aus dem Bankabgleich mitgebrachte Zahlung passt (noch) nicht: sagen, warum und was zu tun ist. */
export function WantedPaymentNote({ wanted }: { wanted: WantedPaymentDto }) {
  return (
    <div role="note" className="space-y-1 rounded-md bg-seal-tint/12 px-3 py-2 text-ink">
      <p className="font-medium">Zahlung aus dem Bankabgleich: {paymentLabel(wanted)}</p>
      <p>{wanted.problem}</p>
      <AllowedLink href="/bankabgleich" className="inline-block font-medium text-pen underline">
        Zurück zum Bankabgleich
      </AllowedLink>
    </div>
  );
}

/** Offen gebuchter Beleg: nur noch die Zahlung verknuepfen. */
export function LinkPayment({ id, payments, onLinked }: { id: string; payments: ReceiptPaymentsDto; onLinked: () => void }) {
  const router = useRouter();
  const book = useBookWithPayment(id);
  const [picked, setPicked] = useState<string | null>(payments.preselected);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const payment = payments.matches.find((m) => m.transactionId === picked) ?? null;

  async function link() {
    if (payment === null || busy) return;
    setBusy(true);
    setError(null);
    const r = await book(payment);
    if (r.ok) onLinked();
    else {
      setError(r.error);
      setBusy(false);
    }
    router.refresh();
  }

  return (
    <div className="space-y-3">
      <ReceiptPaymentChoice matches={payments.matches} value={payment?.transactionId ?? null} onChange={setPicked} disabled={busy} />
      <Button variant="primary" disabled={payment === null || busy} onClick={() => void link()}>
        {busy ? "Wird verknüpft …" : "Mit dieser Zahlung verknüpfen"}
      </Button>
      {error ? (
        <p role="alert" className="text-stamp">
          {error}
        </p>
      ) : null}
    </div>
  );
}
