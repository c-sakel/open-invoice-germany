"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { bookIncomingAction, reverseIncomingBookingAction, saveIncomingAllocationAction } from "@/app/actions/accounting-incoming";
import { Button } from "@/components/ui/Button";
import { inputCls } from "@/components/forms/fields";
import { accountingErrorText, dayLabel, entryNumber } from "@/components/accounting/accounting-ui";
import { formatCents } from "@/lib/money";
import { ENTERTAINMENT_KEY } from "@/domain/accounting/incoming/suggest-rules";
import type { IncomingPanelDto } from "./incoming-accounting-core";
import {
  buildAllocationInput,
  calcLine,
  centsToInput,
  emptyLine,
  formEntertainmentHint,
  HINT_TEXT,
  INCOMING_DISCLAIMER,
  lineFromSource,
  linesSignature,
  splitEntertainmentLine,
  taxCodeLabel,
  totalsOf,
  BOOKING_MODE_LABEL,
  type AllocLineState,
} from "./incoming-accounting-ui";

type Msg = { text: string; failed: boolean } | null;

function Notice({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <p role={msg.failed ? "alert" : "status"} className={msg.failed ? "text-sm text-red-900" : "text-sm text-ink-muted"}>
      {msg.text}
    </p>
  );
}

/**
 * Kontierung und Buchung eines Eingangsbelegs (nur bei eingeschalteter Buchhaltung). Gespeichert wird erst per Klick;
 * ein uebernommener Vorschlag bleibt bis dahin markiert. Gebuchte Belege zeigen die Kontierung nur noch an.
 */
export function IncomingBookingPanel({ id, dto }: { id: string; dto: IncomingPanelDto }) {
  const { view } = dto;
  const booked = view.booking !== null;
  const router = useRouter();
  const initial = (): AllocLineState[] => (view.allocation.lines.length > 0 ? view.allocation.lines.map((l) => lineFromSource(l)) : [emptyLine()]);
  // Einlagekonto nur für Rechnungen, nicht für Gutschriften (Erstattung auf Einlage wäre eine Entnahme).
  const payAccounts = view.docType === "CREDIT_NOTE" ? dto.moneyAccounts.filter((a) => a.systemKey !== "PRIVATE_DEPOSIT") : dto.moneyAccounts;
  const [lines, setLines] = useState<AllocLineState[]>(initial);
  const [savedSig, setSavedSig] = useState<string>(() => (view.allocation.lines.length > 0 ? linesSignature(initial()) : ""));
  const [suggested, setSuggested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [mode, setMode] = useState<"OPEN" | "PAID">("OPEN");
  const [account, setAccount] = useState<string>(() => String(payAccounts.find((a) => a.systemKey === "BANK")?.number ?? payAccounts[0]?.number ?? ""));
  const [bookingDate, setBookingDate] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [reason, setReason] = useState("");

  const gross = view.header.grossCents;
  const totals = totalsOf(lines, gross);
  const dirty = linesSignature(lines) !== savedSig;
  const entertainment = booked ? view.hints.includes("ENTERTAINMENT_UNSPLIT") : formEntertainmentHint(lines);
  const catName = (key: string) => dto.categories.find((c) => c.key === key)?.name ?? key;
  const diffBad = totals.differenceCents !== null && totals.differenceCents !== 0;

  function update(key: string, patch: Partial<AllocLineState>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function onCategory(key: string, categoryKey: string) {
    const def = dto.categories.find((c) => c.key === categoryKey)?.defaultTaxCode ?? null;
    const known = def !== null && dto.taxCodes.some((t) => t.code === def);
    update(key, known ? { categoryKey, taxCode: def, tax: "", taxTouched: false } : { categoryKey });
  }

  function applySuggestion() {
    setLines(view.suggestion.map((l) => lineFromSource(l)));
    setSuggested(true);
    setMsg({ text: "Vorschlag übernommen, noch nicht gespeichert.", failed: false });
  }

  async function save() {
    const built = buildAllocationInput(lines);
    if (!built.ok) {
      setMsg({ text: built.error, failed: true });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const r = await saveIncomingAllocationAction(id, built.input);
      if (r.ok) {
        setSavedSig(linesSignature(lines));
        setSuggested(false);
        setMsg({ text: "Kontierung gespeichert.", failed: false });
        router.refresh();
      } else setMsg({ text: r.error, failed: true });
    } catch {
      setMsg({ text: "Die Kontierung konnte nicht gespeichert werden.", failed: true });
    } finally {
      setBusy(false);
    }
  }

  async function book() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await bookIncomingAction(id, {
        mode,
        ...(mode === "PAID" ? { moneyAccountNumber: Number(account) } : {}),
        ...(bookingDate !== "" ? { bookingDate } : {}),
      });
      if (r.ok) {
        setConfirming(false);
        setMsg({ text: `Gebucht als ${entryNumber(r.data.seq, r.data.fiscalYear)}.`, failed: false });
        router.refresh();
      } else setMsg({ text: r.error, failed: true });
    } catch {
      setMsg({ text: "Der Beleg konnte nicht gebucht werden.", failed: true });
    } finally {
      setBusy(false);
    }
  }

  async function reverse() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await reverseIncomingBookingAction(id, { reason });
      if (r.ok) {
        setReversing(false);
        setReason("");
        setMsg({ text: r.data.shifted ? "Buchung storniert (Datum wegen geschlossener Periode verschoben)." : "Buchung storniert.", failed: false });
        router.refresh();
      } else setMsg({ text: r.error, failed: true });
    } catch {
      setMsg({ text: "Die Buchung konnte nicht storniert werden.", failed: true });
    } finally {
      setBusy(false);
    }
  }

  const blockerTexts = view.blockers.map((c) => accountingErrorText(c));
  const canBook = !booked && !dirty && !diffBad && totals.allValid && view.blockers.length === 0 && (mode === "OPEN" || account !== "") && !busy;

  return (
    <section aria-label="Kontierung und Buchung" className="space-y-4 rounded-md border border-rule bg-paper p-4 text-sm">
      <div className="space-y-1">
        <h2 className="text-base font-medium text-ink">Kontierung und Buchung</h2>
        <p className="text-xs text-ink-muted">{INCOMING_DISCLAIMER}</p>
      </div>

      {booked && view.booking ? (
        <div className="space-y-2">
          <p>
            Gebucht als{" "}
            <Link href={`/buchhaltung/journal?year=${view.booking.fiscalYear}`} className="font-medium underline">
              {entryNumber(view.booking.seq, view.booking.fiscalYear)}
            </Link>{" "}
            · {BOOKING_MODE_LABEL[view.booking.mode]} · Buchungsdatum {dayLabel(view.booking.bookingDay)}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <caption className="sr-only">Gebuchte Kontierung</caption>
              <thead className="text-xs text-ink-muted">
                <tr>
                  <th className="py-1 pr-3 font-medium">Kategorie</th>
                  <th className="py-1 pr-3 text-right font-medium">Netto</th>
                  <th className="py-1 pr-3 font-medium">Steuerschlüssel</th>
                  <th className="py-1 pr-3 text-right font-medium">Steuer</th>
                  <th className="py-1 font-medium">Text</th>
                </tr>
              </thead>
              <tbody>
                {view.allocation.lines.map((l) => (
                  <tr key={l.lineNo} className="border-t border-rule">
                    <td className="py-1 pr-3">{catName(l.categoryKey)}</td>
                    <td className="py-1 pr-3 text-right tabular-nums">{formatCents(l.netCents)}</td>
                    <td className="py-1 pr-3">{taxCodeLabel(l.taxCode)}</td>
                    <td className="py-1 pr-3 text-right tabular-nums">{formatCents(l.taxCents)}</td>
                    <td className="py-1">{l.text ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {view.reverseBlockers.length > 0 ? (
            <p className="text-ink-muted">Stornieren nicht möglich: {view.reverseBlockers.map((c) => accountingErrorText(c)).join(" ")}</p>
          ) : reversing ? (
            <div className="space-y-2">
              <label className="block text-xs text-ink-muted" htmlFor="incoming-reverse-reason">
                Begründung (10 bis 500 Zeichen)
              </label>
              <textarea id="incoming-reverse-reason" className={`${inputCls} w-full`} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
              <div className="flex gap-2">
                <Button variant="danger-quiet" disabled={busy || reason.trim().length < 10} onClick={() => void reverse()}>
                  {busy ? "Storno …" : "Buchung jetzt stornieren"}
                </Button>
                <Button variant="quiet" disabled={busy} onClick={() => setReversing(false)}>
                  Abbrechen
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="secondary" onClick={() => setReversing(true)}>
              Buchung stornieren
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {view.suggestion.length > 0 ? (
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="secondary" disabled={busy} onClick={applySuggestion}>
                Vorschlag übernehmen
              </Button>
              <span className="text-xs text-ink-muted">Der Vorschlag wird erst mit „Kontierung speichern“ übernommen.</span>
            </div>
          ) : null}
          {suggested ? (
            <p role="note" className="rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-xs text-ink">
              Vorschlag (noch nicht gespeichert): bitte Kategorien und Beträge prüfen.
            </p>
          ) : null}

          <ul className="space-y-3">
            {lines.map((l, i) => {
              const c = calcLine(l);
              const code = dto.taxCodes.find((t) => t.code === l.taxCode);
              const taxEditable = code !== undefined && !code.selfAssessed && (code.rateBasisPoints > 0 || code.directAmount);
              const taxValue = l.taxTouched ? l.tax : c.taxCents !== null ? centsToInput(c.taxCents) : "";
              return (
                <li key={l.key} className="grid gap-2 rounded-md border border-rule p-2 sm:grid-cols-[1.4fr_0.8fr_1.2fr_0.8fr] ">
                  <label className="text-xs text-ink-muted">
                    Kategorie
                    <select className={`${inputCls} mt-1 w-full`} aria-label={`Kategorie Zeile ${i + 1}`} value={l.categoryKey} onChange={(e) => onCategory(l.key, e.target.value)}>
                      <option value="">Bitte wählen</option>
                      {dto.categories.map((cat) => (
                        <option key={cat.key} value={cat.key}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs text-ink-muted">
                    Netto
                    <input className={`${inputCls} mt-1 w-full text-right`} inputMode="decimal" aria-label={`Netto Zeile ${i + 1}`} value={l.net} onChange={(e) => update(l.key, { net: e.target.value })} />
                  </label>
                  <label className="text-xs text-ink-muted">
                    Steuerschlüssel
                    <select
                      className={`${inputCls} mt-1 w-full`}
                      aria-label={`Steuerschlüssel Zeile ${i + 1}`}
                      value={l.taxCode}
                      onChange={(e) => update(l.key, { taxCode: e.target.value, tax: "", taxTouched: false })}
                    >
                      {dto.taxCodes.map((t) => (
                        <option key={t.code} value={t.code}>
                          {taxCodeLabel(t.code)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs text-ink-muted">
                    Steuer
                    <input
                      className={`${inputCls} mt-1 w-full text-right`}
                      inputMode="decimal"
                      aria-label={`Steuer Zeile ${i + 1}`}
                      value={taxEditable ? taxValue : code?.selfAssessed && c.taxCents !== null ? `${centsToInput(c.taxCents)} (selbst geschuldet)` : "0,00"}
                      readOnly={!taxEditable}
                      onChange={(e) => update(l.key, { tax: e.target.value, taxTouched: true })}
                    />
                  </label>
                  <label className="text-xs text-ink-muted sm:col-span-3">
                    Text (optional)
                    <input className={`${inputCls} mt-1 w-full`} maxLength={200} aria-label={`Text Zeile ${i + 1}`} value={l.text} onChange={(e) => update(l.key, { text: e.target.value })} />
                  </label>
                  <div className="flex items-end gap-2">
                    {l.categoryKey === ENTERTAINMENT_KEY ? (
                      <Button variant="secondary" size="sm" onClick={() => setLines((ls) => ls.flatMap((x) => (x.key === l.key ? splitEntertainmentLine(x) : [x])))}>
                        Bewirtung 70/30
                      </Button>
                    ) : null}
                    {lines.length > 1 ? (
                      <Button variant="danger-quiet" size="sm" aria-label={`Zeile ${i + 1} entfernen`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                        Entfernen
                      </Button>
                    ) : null}
                  </div>
                  {c.error ? (
                    <p role="alert" className="text-xs text-red-900 sm:col-span-4">
                      {c.error}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <Button variant="secondary" size="sm" onClick={() => setLines((ls) => [...ls, emptyLine()])} disabled={lines.length >= 50}>
            Zeile hinzufügen
          </Button>

          {entertainment ? (
            <p role="note" className="rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-xs text-ink">
              {HINT_TEXT.ENTERTAINMENT_UNSPLIT}
            </p>
          ) : null}
          {view.hints.includes("RATE_SPLIT_DIFFERS") ? (
            <p role="note" className="rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-xs text-ink">
              {HINT_TEXT.RATE_SPLIT_DIFFERS}
            </p>
          ) : null}
          {view.hints.includes("REVERSE_CHARGE_MISSING") ? (
            <p role="note" className="rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-xs text-ink">
              {HINT_TEXT.REVERSE_CHARGE_MISSING}
            </p>
          ) : null}

          <p role={diffBad ? "alert" : "status"} className={diffBad ? "font-medium text-red-900" : "text-ink-soft"}>
            {gross === null
              ? "Belegbrutto fehlt: bitte zuerst die Kopfdaten erfassen."
              : totals.sumCents === null
                ? `Belegbrutto ${formatCents(gross)}, Summe noch nicht berechenbar.`
                : `Summe ${formatCents(totals.sumCents)} von Belegbrutto ${formatCents(gross)} · Differenz ${formatCents(totals.differenceCents ?? 0)}${diffBad ? " (Buchen gesperrt)" : ""}`}
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" disabled={busy || !dirty} onClick={() => void save()}>
              {busy ? "Speichern …" : "Kontierung speichern"}
            </Button>
            {dirty ? <span className="text-xs text-ink-muted">Ungespeicherte Änderungen: erst speichern, dann buchen.</span> : null}
          </div>

          <fieldset className="space-y-2 border-t border-rule pt-3">
            <legend className="text-sm font-medium text-ink">Buchen</legend>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2">
                <input type="radio" name="incoming-mode" checked={mode === "OPEN"} onChange={() => setMode("OPEN")} /> {BOOKING_MODE_LABEL.OPEN}
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="incoming-mode" checked={mode === "PAID"} onChange={() => setMode("PAID")} /> {BOOKING_MODE_LABEL.PAID}
              </label>
            </div>
            {mode === "PAID" ? (
              <label className="block text-xs text-ink-muted">
                Bezahlt über
                <select className={`${inputCls} mt-1 w-full sm:w-72`} aria-label="Geldkonto" value={account} onChange={(e) => setAccount(e.target.value)}>
                  {payAccounts.map((a) => (
                    <option key={a.number} value={a.number}>
                      {a.systemKey === "PRIVATE_DEPOSIT" ? `Privat bezahlt (Einlage), ${a.number} ${a.name}` : `${a.number} ${a.name}`}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="block text-xs text-ink-muted">
              Buchungsdatum (leer = Belegdatum{view.header.issueDay ? ` ${dayLabel(view.header.issueDay)}` : ""})
              <input type="date" className={`${inputCls} mt-1 w-full sm:w-48`} aria-label="Buchungsdatum" value={bookingDate} onChange={(e) => setBookingDate(e.target.value)} />
            </label>
            {blockerTexts.length > 0 ? (
              <ul role="note" className="list-disc space-y-0.5 pl-5 text-xs text-ink-muted">
                {blockerTexts.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            ) : null}
            {confirming ? (
              <div className="space-y-2 rounded-md border border-rule bg-sheet p-3">
                <p>
                  Beleg verbindlich buchen? Die Buchung bekommt eine Nummer und kann danach nur per Storno rückgängig gemacht werden. {INCOMING_DISCLAIMER}
                </p>
                <div className="flex gap-2">
                  <Button variant="primary" disabled={!canBook} onClick={() => void book()}>
                    {busy ? "Buchen …" : "Jetzt buchen"}
                  </Button>
                  <Button variant="quiet" disabled={busy} onClick={() => setConfirming(false)}>
                    Abbrechen
                  </Button>
                </div>
              </div>
            ) : (
              <Button variant="primary" disabled={!canBook} onClick={() => setConfirming(true)}>
                Buchen
              </Button>
            )}
          </fieldset>
        </div>
      )}
      <Notice msg={msg} />
    </section>
  );
}
