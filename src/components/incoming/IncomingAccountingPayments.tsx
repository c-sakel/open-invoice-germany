"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import { newUuid } from "@/lib/uuid";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { recordIncomingPaymentAction, reverseIncomingPaymentAction } from "@/app/actions/accounting-incoming";
import { Button } from "@/components/ui/Button";
import { inputCls } from "@/components/forms/fields";
import { dayLabel } from "@/components/accounting/accounting-ui";
import { FX_DIFFERENCE_MAX_BP } from "@/domain/accounting/constants";
import { withinFxTolerance } from "@/domain/accounting/incoming/fx-amounts";
import { formatCents } from "@/lib/money";
import type { IncomingPanelDto } from "./incoming-accounting-core";
import { buildPaymentInput, centsToInput, INCOMING_DISCLAIMER, type PaymentFormState } from "./incoming-accounting-ui";

type Msg = { text: string; failed: boolean } | null;

function newKey(): string {
  return newUuid();
}

/** Zahlungen zu einem gebuchten Eingangsbeleg: offener Betrag, Skonto-Hinweis, erfassen, Liste, Storno. */
export function IncomingAccountingPayments({ id, dto }: { id: string; dto: IncomingPanelDto }) {
  const { view } = dto;
  const mayEdit = useMayEdit();
  const router = useRouter();
  const open = view.openCents ?? 0;
  // Einlagekonto („privat bezahlt“) nur bei Zahlungen an den Lieferanten, nie bei Erstattungen (das wäre eine Entnahme).
  const accounts = view.openDirection === "RECEIVABLE" ? dto.moneyAccounts.filter((a) => a.systemKey !== "PRIVATE_DEPOSIT") : dto.moneyAccounts;
  const usable = accounts.filter((a) => !a.blockedVia);
  const bank = usable.find((a) => a.systemKey === "BANK") ?? usable.find((a) => a.systemKey !== "PRIVATE_DEPOSIT") ?? usable[0];
  const [form, setForm] = useState<PaymentFormState>({ amount: open > 0 ? centsToInput(open) : "", skonto: "", paidAt: dto.today, moneyAccountNumber: String(bank?.number ?? ""), note: "" });
  // Eine Id je Formularaufruf: ein Doppelklick oder eine Wiederholung legt keine zweite Zahlung an.
  const [key, setKey] = useState<string>(newKey);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const booked = view.booking !== null;
  if (!booked || view.booking === null) return null;
  const receivable = view.openDirection === "RECEIVABLE";
  const suggestion = view.skontoSuggestion;

  // Fremdwaehrung: Weicht die Zahlung vom offenen Betrag ab, kann der Unterschied eine Kursdifferenz sein.
  const typed = buildPaymentInput(form);
  const fxGap = view.fx && typed.ok ? open - typed.input.amountCents - typed.input.skontoCents : 0;
  const asksFx = fxGap !== 0 && withinFxTolerance(open, open - fxGap, FX_DIFFERENCE_MAX_BP);

  function set(patch: Partial<PaymentFormState>) {
    // Geänderte Eingaben sind eine neue Zahlung: neue Idempotenz-Id (nur eine identische Wiederholung behält sie).
    setKey(newKey());
    setForm((f) => ({ ...f, ...patch }));
  }

  async function submit() {
    const built = buildPaymentInput({ ...form, fxSettled: asksFx && form.fxSettled });
    if (!built.ok) {
      setMsg({ text: built.error, failed: true });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const r = await recordIncomingPaymentAction(id, { ...built.input, idempotencyKey: key });
      if (r.ok) {
        setKey(newKey());
        setMsg({ text: r.data.replayed ? "Die Zahlung war bereits erfasst." : "Zahlung erfasst.", failed: false });
        setForm((f) => ({ ...f, amount: r.data.openCents > 0 ? centsToInput(r.data.openCents) : "", skonto: "", note: "", fxSettled: false }));
        router.refresh();
      } else setMsg({ text: r.error, failed: true });
    } catch {
      setMsg({ text: "Die Zahlung konnte nicht erfasst werden.", failed: true });
    } finally {
      setBusy(false);
    }
  }

  async function reverse(paymentId: string) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await reverseIncomingPaymentAction(id, paymentId, { reason });
      if (r.ok) {
        setReversingId(null);
        setReason("");
        setMsg({ text: r.data.shifted ? "Zahlung storniert (Datum wegen geschlossener Periode verschoben)." : "Zahlung storniert.", failed: false });
        router.refresh();
      } else setMsg({ text: r.error, failed: true });
    } catch {
      setMsg({ text: "Die Zahlung konnte nicht storniert werden.", failed: true });
    } finally {
      setBusy(false);
    }
  }

  const paidMode = view.booking.mode === "PAID";
  return (
    <section aria-label="Zahlungen zur Buchung" className="space-y-3 rounded-md border border-rule bg-paper p-4 text-sm">
      <div className="space-y-1">
        <h2 className="text-base font-medium text-ink">Zahlungen</h2>
        <p className="text-xs text-ink-muted">{INCOMING_DISCLAIMER}</p>
      </div>

      {paidMode ? (
        <p>Sofort bezahlt gebucht: keine weiteren Zahlungen nötig.</p>
      ) : (
        <>
          <p>
            Offen: <span className="font-medium tabular-nums">{formatCents(open)}</span> {receivable ? "(Forderung an den Lieferanten, Erstattung)" : "(Verbindlichkeit)"}
          </p>
          {suggestion && mayEdit ? (
            <div role="note" className="flex flex-wrap items-center gap-3 rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-xs text-ink">
              <span>
                Skonto bis {dayLabel(suggestion.until)}: {(suggestion.percentBp / 100).toLocaleString("de-DE", { minimumFractionDigits: 2 })} % = {formatCents(suggestion.discountCents)}, zu zahlen {formatCents(suggestion.payCents)}.
              </span>
              <Button variant="secondary" size="sm" onClick={() => set({ amount: centsToInput(suggestion.payCents), skonto: centsToInput(suggestion.discountCents) })}>
                Skonto übernehmen
              </Button>
            </div>
          ) : null}
          {open > 0 && !mayEdit ? null : open > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs text-ink-muted">
                Betrag
                <input className={`${inputCls} mt-1 w-full text-right`} inputMode="decimal" aria-label="Zahlbetrag" value={form.amount} onChange={(e) => set({ amount: e.target.value })} />
              </label>
              <label className="text-xs text-ink-muted">
                Skonto
                <input className={`${inputCls} mt-1 w-full text-right`} inputMode="decimal" aria-label="Skonto" value={form.skonto} onChange={(e) => set({ skonto: e.target.value })} />
              </label>
              <label className="text-xs text-ink-muted">
                Zahltag
                <input type="date" className={`${inputCls} mt-1 w-full`} aria-label="Zahltag" value={form.paidAt} onChange={(e) => set({ paidAt: e.target.value })} />
              </label>
              <label className="text-xs text-ink-muted">
                Geldkonto
                <select className={`${inputCls} mt-1 w-full`} aria-label="Geldkonto der Zahlung" value={form.moneyAccountNumber} onChange={(e) => set({ moneyAccountNumber: e.target.value })}>
                  {form.moneyAccountNumber === "" ? <option value="">Bitte wählen</option> : null}
                  {accounts.map((a) => (
                    <option key={a.number} value={a.number} disabled={!!a.blockedVia}>
                      {a.systemKey === "PRIVATE_DEPOSIT" ? `Privat bezahlt (Einlage), ${a.number} ${a.name}` : `${a.number} ${a.name}`}
                      {a.blockedVia === "BANK" ? " – läuft über den Bankabgleich" : a.blockedVia === "CASHBOOK" ? " – läuft über das Kassenbuch" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-ink-muted sm:col-span-2">
                Notiz (optional)
                <input className={`${inputCls} mt-1 w-full`} maxLength={200} aria-label="Zahlungsnotiz" value={form.note} onChange={(e) => set({ note: e.target.value })} />
              </label>
              {asksFx ? (
                <label className="flex items-start gap-2 sm:col-span-2">
                  <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-pen" checked={form.fxSettled ?? false} onChange={(e) => set({ fxSettled: e.target.checked })} />
                  <span>Damit ist der Beleg vollständig bezahlt ({formatCents(Math.abs(fxGap))} Kursdifferenz)</span>
                </label>
              ) : null}
              <div className="flex items-end">
                <Button variant="primary" disabled={busy} onClick={() => void submit()}>
                  {busy ? "Erfassen …" : "Zahlung erfassen"}
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-ink-muted">Nichts offen.</p>
          )}
        </>
      )}

      {view.payments.length > 0 ? (
        <ul className="divide-y divide-rule" aria-label="Zahlungsliste">
          {view.payments.map((p) => (
            <li key={p.id} className="space-y-2 py-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>{dayLabel(p.paidDay)}</span>
                <span className="tabular-nums">{formatCents(p.amountCents)}</span>
                {p.skontoCents > 0 ? <span className="tabular-nums text-ink-soft">Skonto {formatCents(p.skontoCents)}</span> : null}
                {p.fxDifferenceCents ? <span className="tabular-nums text-ink-soft">Kursdifferenz {formatCents(Math.abs(p.fxDifferenceCents))}</span> : null}
                <span className="text-ink-muted">Konto {p.moneyAccountNumber}</span>
                {p.reversesPaymentId !== null ? <span className="rounded bg-well px-1.5 text-xs">Storno</span> : !p.active ? <span className="rounded bg-well px-1.5 text-xs">storniert</span> : null}
                {p.note ? <span className="text-ink-soft [overflow-wrap:anywhere]">{p.note}</span> : null}
                {p.active && mayEdit ? (
                  <Button variant="danger-quiet" size="sm" disabled={busy} onClick={() => { setReversingId(reversingId === p.id ? null : p.id); setReason(""); }}>
                    Zahlung stornieren
                  </Button>
                ) : null}
              </div>
              {reversingId === p.id ? (
                <div className="space-y-2">
                  <label className="block text-xs text-ink-muted" htmlFor={`pay-reason-${p.id}`}>
                    Begründung (10 bis 500 Zeichen)
                  </label>
                  <textarea id={`pay-reason-${p.id}`} className={`${inputCls} w-full`} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
                  <Button variant="danger-quiet" disabled={busy || reason.trim().length < 10} onClick={() => void reverse(p.id)}>
                    Zahlung jetzt stornieren
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {msg ? (
        <p role={msg.failed ? "alert" : "status"} className={msg.failed ? "text-sm text-red-900" : "text-sm text-ink-muted"}>
          {msg.text}
        </p>
      ) : null}
    </section>
  );
}
