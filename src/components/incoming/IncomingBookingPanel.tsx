"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { reverseIncomingBookingAction } from "@/app/actions/accounting-incoming";
import { Button, buttonClass } from "@/components/ui/Button";
import { inputCls } from "@/components/forms/fields";
import { accountingErrorText, dayLabel, entryNumber } from "@/components/accounting/accounting-ui";
import { formatCents } from "@/lib/money";
import type { SuggestionTaxLine } from "@/domain/accounting/incoming/suggest-rules";
import type { BookDto, IncomingPanelDto, ReceiptPaymentsDto } from "./incoming-accounting-core";
import { BOOKING_MODE_LABEL, INCOMING_DISCLAIMER, taxCodeLabel } from "./incoming-accounting-ui";
import { IncomingBookingForm } from "./IncomingBookingForm";
import { LinkPayment, WantedPaymentNote } from "./ReceiptPayments";

/** Naechster ungebuchter Beleg und wie viele ausser diesem noch offen sind. */
export interface NextOpenDto {
  id: string;
  count: number;
}

interface Props {
  id: string;
  dto: IncomingPanelDto;
  taxes?: readonly SuggestionTaxLine[];
  eInvoice?: boolean;
  nextOpen?: NextOpenDto | null;
  payments?: ReceiptPaymentsDto | null;
  /** Der Weg begann im Bankabgleich: Danach geht es dorthin zurueck. */
  fromBank?: boolean;
}

const NOTE = "rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-ink";

/**
 * Buchung eines Belegs (nur bei eingeschalteter Buchhaltung): vorausgefuelltes Formular mit einem Knopf und einer
 * Bestaetigung, danach die gebuchte Ansicht mit Storno. Die Meldung ueberlebt den Wechsel zwischen beiden.
 */
export function IncomingBookingPanel({ id, dto, taxes = [], eInvoice = false, nextOpen, payments = null, fromBank = false }: Props) {
  const { view } = dto;
  const router = useRouter();
  const [done, setDone] = useState<BookDto | null>(null);
  const [msg, setMsg] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [reason, setReason] = useState("");
  const statusRef = useRef<HTMLParagraphElement>(null);

  // Nach dem Buchen den Fokus auf das Ergebnis setzen (Screenreader, Tastatur).
  useEffect(() => {
    if (done) statusRef.current?.focus();
  }, [done]);

  async function reverse() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await reverseIncomingBookingAction(id, { reason });
      if (r.ok) {
        setReversing(false);
        setReason("");
        setDone(null);
        setMsg({ text: r.data.shifted ? "Buchung storniert (Datum wegen geschlossener Periode verschoben)." : "Buchung storniert.", failed: false });
        router.refresh();
      } else setMsg({ text: r.error, failed: true });
    } catch {
      setMsg({ text: "Die Buchung konnte nicht storniert werden.", failed: true });
    } finally {
      setBusy(false);
    }
  }

  const booking = view.booking;
  const booked = booking ?? done;
  const catName = (key: string) => dto.categories.find((c) => c.key === key)?.name ?? key;

  return (
    <section aria-label="Kontierung und Buchung" className="space-y-4 rounded-[var(--radius-card)] border border-rule bg-sheet p-4 text-sm">
      <h2 className="text-base font-medium text-ink">Buchung</h2>
      {payments?.wanted && !done ? <WantedPaymentNote wanted={payments.wanted} /> : null}

      {booked ? (
        <div className="space-y-3">
          <p ref={statusRef} tabIndex={-1} role="status" className="text-ink outline-none">
            <span aria-hidden="true" className="text-ledger">✓ </span>
            Gebucht als{" "}
            <Link href={`/buchhaltung/journal?year=${booked.fiscalYear}`} className="font-medium underline">
              {entryNumber(booked.seq, booked.fiscalYear)}
            </Link>
            {booking ? ` · ${BOOKING_MODE_LABEL[booking.mode]} · Buchungsdatum ${dayLabel(booking.bookingDay)}` : null}
          </p>
          {fromBank ? (
            <Link href="/bankabgleich" className={buttonClass("primary")}>
              Zurück zum Bankabgleich
            </Link>
          ) : nextOpen !== undefined ? (
            nextOpen ? (
              <Link href={`/eingang/${nextOpen.id}`} className={buttonClass(done ? "primary" : "secondary")}>
                Nächster offener Beleg ({nextOpen.count} offen)
              </Link>
            ) : (
              <p className="text-ink-soft">Alle anderen Belege sind gebucht.</p>
            )
          ) : null}
        </div>
      ) : null}

      {booking && payments && payments.matches.length > 0 ? (
        <LinkPayment
          key={payments.matches.map((m) => m.transactionId).join()}
          id={id}
          payments={payments}
          onLinked={() => setMsg({ text: "Zahlung verknüpft.", failed: false })}
        />
      ) : null}

      {booking ? (
        <div className="space-y-3">
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <caption className="sr-only">Gebuchte Kontierung</caption>
              <thead className="text-xs text-ink-muted">
                <tr>
                  <th className="py-1 pr-3 font-medium">Kategorie</th>
                  <th className="py-1 pr-3 text-right font-medium">Netto</th>
                  <th className="py-1 pr-3 font-medium">Umsatzsteuer</th>
                  <th className="py-1 text-right font-medium">Steuer</th>
                </tr>
              </thead>
              <tbody>
                {view.allocation.lines.map((l) => (
                  <tr key={l.lineNo} className="border-t border-rule align-top">
                    <td className="py-1.5 pr-3">
                      {catName(l.categoryKey)}
                      {l.text ? <span className="block text-xs text-ink-muted [overflow-wrap:anywhere]">{l.text}</span> : null}
                    </td>
                    <td className="py-1.5 pr-3 text-right whitespace-nowrap tabular-nums">{formatCents(l.netCents)}</td>
                    <td className="py-1.5 pr-3">{taxCodeLabel(l.taxCode)}</td>
                    <td className="py-1.5 text-right whitespace-nowrap tabular-nums">{formatCents(l.taxCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {view.reverseBlockers.length > 0 ? (
            <p className="text-ink-muted">Stornieren nicht möglich: {view.reverseBlockers.map((c) => accountingErrorText(c)).join(" ")}</p>
          ) : reversing ? (
            <div className="space-y-2">
              <label className="block font-medium text-ink-soft" htmlFor="incoming-reverse-reason">
                Begründung (10 bis 500 Zeichen)
              </label>
              <textarea id="incoming-reverse-reason" autoFocus className={`${inputCls} w-full`} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                <Button variant="danger-quiet" disabled={busy || reason.trim().length < 10} onClick={() => void reverse()}>
                  {busy ? "Storno …" : "Buchung jetzt stornieren"}
                </Button>
                <Button variant="quiet" disabled={busy} onClick={() => setReversing(false)}>
                  Abbrechen
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="quiet" size="sm" onClick={() => setReversing(true)}>
              Buchung stornieren
            </Button>
          )}
        </div>
      ) : booked ? null : view.blockers.includes("INCOMING_NOT_BOOKABLE") ? (
        <p role="note" className={NOTE}>
          {view.docType === "OTHER"
            ? "Der Belegtyp „Sonstiger Beleg“ wird nicht gebucht. Ist es eine Rechnung oder Quittung, bitte den Belegtyp ändern."
            : view.status === "REJECTED"
              ? "Der Beleg ist abgelehnt und wird nicht gebucht."
              : "Der Beleg ist als mögliche Dublette markiert und wird nicht gebucht."}
        </p>
      ) : view.header.grossCents === null ? (
        <p role="note" className={NOTE}>
          Zuerst die Angaben zum Beleg speichern (Betrag und Datum), dann lässt er sich buchen.
        </p>
      ) : (
        <IncomingBookingForm id={id} dto={dto} taxes={taxes} eInvoice={eInvoice} payments={payments} onBooked={(r) => { setMsg(null); setDone(r); }} />
      )}
      {msg ? (
        <p role={msg.failed ? "alert" : "status"} className={msg.failed ? "text-stamp" : "text-ink-soft"}>
          {msg.text}
        </p>
      ) : null}
      <p className="border-t border-rule pt-3 text-xs text-ink-muted">{INCOMING_DISCLAIMER}</p>
    </section>
  );
}
