"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { useRef, useState } from "react";
import { payIncomeAction, payIncomeFromBankAction, reverseIncomePaymentAction } from "@/app/actions/income";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";
import type { IncomePaymentMethod } from "@/domain/income/types";
import { fromCents, toCents } from "@/lib/editor/parse";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import { PAY_METHOD_LABEL } from "./income-ui";

export interface PaymentRow {
  id: string;
  /** Anzeige, schon formatiert. */
  day: string;
  amountCents: number;
  skontoCents: number;
  method: string;
  viaBank: boolean;
  takenBack: boolean;
}

export interface BankHitRow {
  transactionId: string;
  day: string;
  name: string | null;
  text: string;
  amountCents: number;
  paymentCents: number;
  sure: boolean;
}

interface Props {
  id: string;
  openCents: number;
  payments: PaymentRow[];
  hits: BankHitRow[];
  /** Skonto gibt es nur bei Verkaeufen. */
  skonto: boolean;
  today: string;
}

const full = `${inputCls} w-full min-w-0`;

/** Zahlungen einer Einnahme: passende Bankumsaetze, Zahlung von Hand, Ruecknahme. */
export function IncomePayments({ id, openCents, payments, hits, skonto, today }: Props) {
  const mayEdit = useMayEdit();
  const action = useAction();
  // null = Vorgabe: der offene Betrag (nach jeder Zahlung der neue Rest).
  const [typed, setTyped] = useState<string | null>(null);
  const amount = typed ?? fromCents(openCents);
  const [discount, setDiscount] = useState("");
  const [paidAt, setPaidAt] = useState(today);
  const [method, setMethod] = useState<IncomePaymentMethod>("TRANSFER");
  const [back, setBack] = useState<PaymentRow | null>(null);
  const [reason, setReason] = useState("");
  const dialog = useRef<ConfirmDialogHandle>(null);
  /** Bleibt bei „keine Verbindung“ gleich, damit ein zweiter Versuch nicht doppelt speichert. */
  const key = useRef<string | null>(null);

  function pay() {
    const cents = toCents(amount);
    const skontoCents = discount.trim() === "" ? 0 : toCents(discount);
    if (cents === null || cents <= 0 || skontoCents === null || skontoCents < 0) return action.setNote({ ok: false, text: "Bitte prüfe den Betrag. Erlaubt sind Zahlen wie 1.190,00." });
    key.current ??= newUuid();
    const idempotencyKey = key.current;
    action.run(
      () => payIncomeAction(id, { amountCents: cents, skontoCents, paidAt, method, idempotencyKey }),
      () => {
        key.current = null;
        setDiscount("");
        setTyped(null);
      },
    );
  }

  return (
    <Card title="Zahlungen">
      <div className="space-y-4 text-sm">
        {payments.length > 0 ? (
          <ul className="divide-y divide-rule">
            {payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className={p.takenBack ? "text-ink-muted line-through" : "text-ink"}>
                  {p.day}, {p.viaBank ? "Bankabgleich" : (PAY_METHOD_LABEL[p.method] ?? p.method)}
                  {p.skontoCents > 0 ? `, Skonto ${formatCents(p.skontoCents)}` : ""}
                </span>
                <span className="flex items-center gap-2">
                  <span className={`tabular font-medium ${p.takenBack ? "text-ink-muted line-through" : "text-ink"}`}>{formatCents(p.amountCents)}</span>
                  {p.takenBack ? (
                    <span className="text-xs text-ink-muted">zurückgenommen</span>
                  ) : !mayEdit ? null : (
                    <Button
                      variant="danger-quiet"
                      size="sm"
                      disabled={action.pending}
                      onClick={() => {
                        setBack(p);
                        setReason("");
                        dialog.current?.open();
                      }}
                    >
                      Zurücknehmen
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        ) : openCents > 0 ? (
          <p className="text-ink-soft">Noch kein Geld eingegangen.</p>
        ) : null}

        {mayEdit && hits.length > 0 ? (
          <div className="space-y-2">
            <p className="font-medium text-ink">Passt dazu vom Bankkonto</p>
            <ul className="space-y-2">
              {hits.map((h) => (
                <li key={h.transactionId} className="flex flex-col gap-2 rounded-md border border-rule bg-paper p-3 sm:flex-row sm:items-center sm:justify-between">
                  <span className="min-w-0">
                    <span className="block font-medium [overflow-wrap:anywhere] text-ink">
                      {formatCents(h.amountCents)} am {h.day}
                      {h.name ? `, ${h.name}` : ""}
                    </span>
                    {h.text ? <span className="block [overflow-wrap:anywhere] text-ink-muted">{h.text}</span> : null}
                  </span>
                  <Button variant={h.sure ? "primary" : "secondary"} disabled={action.pending} onClick={() => action.run(() => payIncomeFromBankAction(id, h.transactionId))} className="min-h-11 shrink-0 sm:min-h-0">
                    Zuordnen
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {mayEdit && openCents > 0 ? (
          <details open={hits.length === 0 && payments.length === 0} className="rounded-md border border-rule p-3">
            <summary className="cursor-pointer font-medium text-ink">Zahlung selbst eintragen</summary>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-1">
                <span className="font-medium text-ink-soft">Betrag</span>
                <input className={`${full} text-right`} inputMode="decimal" value={amount} onChange={(e) => setTyped(e.target.value)} />
              </label>
              <label className="flex min-w-0 flex-col gap-1">
                <span className="font-medium text-ink-soft">Bekommen am</span>
                <input type="date" max={today} className={full} value={paidAt} onChange={(e) => setPaidAt(e.target.value)} />
              </label>
              <label className="flex min-w-0 flex-col gap-1">
                <span className="font-medium text-ink-soft">Wie bezahlt?</span>
                <select className={full} value={method} onChange={(e) => setMethod(e.target.value as IncomePaymentMethod)}>
                  {Object.entries(PAY_METHOD_LABEL).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {skonto ? (
                <label className="flex min-w-0 flex-col gap-1">
                  <span className="font-medium text-ink-soft">Skonto abgezogen (optional)</span>
                  <input className={`${full} text-right`} inputMode="decimal" placeholder="0,00" value={discount} onChange={(e) => setDiscount(e.target.value)} />
                </label>
              ) : null}
            </div>
            <p className="mt-2 text-xs text-ink-muted">
              Kommt das Geld auf dein verbundenes Bankkonto? Dann ordne es im{" "}
              <Link href="/bankabgleich" className="font-medium text-pen hover:underline">
                Bankabgleich
              </Link>{" "}
              zu, sonst steht es doppelt da.
            </p>
            <Button variant="primary" disabled={action.pending} onClick={pay} className="mt-3 min-h-11 w-full sm:min-h-0 sm:w-auto">
              {action.pending ? "Wird gespeichert…" : "Zahlung speichern"}
            </Button>
          </details>
        ) : null}
        <ActionNote note={action.note} />
      </div>
      <ConfirmDialog
        ref={dialog}
        title="Zahlung zurücknehmen?"
        message={
          <div className="space-y-2">
            <p>{back?.viaBank ? "Der Bankumsatz ist danach wieder offen." : "Der Betrag ist danach wieder offen."} Warum nimmst du sie zurück?</p>
            <input className={full} aria-label="Grund" placeholder="Zum Beispiel: falsche Rechnung gewählt" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        }
        confirmLabel="Zurücknehmen"
        tone="danger"
        confirmDisabled={reason.trim().length < 10}
        onConfirm={() => {
          if (back) action.run(() => reverseIncomePaymentAction(id, back.id, reason));
        }}
      />
    </Card>
  );
}
