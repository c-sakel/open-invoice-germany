"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { saveAndBookIncomingAction, saveIncomingAllocationAction } from "@/app/actions/accounting-incoming";
import { Button } from "@/components/ui/Button";
import { inputCls } from "@/components/forms/fields";
import { CategoryPicker } from "@/components/accounting/CategoryPicker";
import { accountingErrorText, dayLabel } from "@/components/accounting/accounting-ui";
import { formatCents } from "@/lib/money";
import { ENTERTAINMENT_NON_DEDUCTIBLE_KEY, FALLBACK_CATEGORY_KEY, type SuggestionTaxLine } from "@/domain/accounting/incoming/suggest-rules";
import type { BookDto, IncomingPanelDto, ReceiptPaymentsDto } from "./incoming-accounting-core";
import { buildAllocationInput, calcLine, centsToInput, emptyLine, HINT_TEXT, lineFromSource, splitEntertainmentLine, taxCodeLabel, totalsOf, type AllocLineState } from "./incoming-accounting-ui";
import { bookingSentence, bookInputFor, formHints, lineForGross, openWayLabel, payAccountLabel, payAccounts, suggestionExtras, taxCodeForCategory, taxPlainHelp, taxPlainLabel, type PayWay } from "./incoming-booking-ui";
import { paymentLabel, ReceiptPaymentChoice, useBookWithPayment } from "./ReceiptPayments";

const NOTE = "rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-sm text-ink";
const CHIP = "rounded bg-pen/10 px-1.5 py-0.5 text-xs font-medium text-ink-soft";
const FIELD = "flex min-w-0 flex-col gap-1";
const LABEL = "font-medium text-ink-soft";
/** Belege, die meist schon bezahlt sind: Der Zahlweg wird nicht geraten. */
const PAID_ON_THE_SPOT: ReadonlySet<string> = new Set(["RECEIPT", "OWN_RECEIPT"]);

interface Props {
  id: string;
  dto: IncomingPanelDto;
  /** Ausgewiesene Steuer des Belegs (E-Rechnung, Erfassung oder Auslesen). */
  taxes: readonly SuggestionTaxLine[];
  /** Die Steuerzeilen stammen aus der E-Rechnung: nur dann gelten die Hinweise zu Satz und § 13b. */
  eInvoice: boolean;
  /** Passende Bankzahlungen: gewaehlt, ersetzt die Zahlung den Zahlweg. */
  payments?: ReceiptPaymentsDto | null;
  onBooked: (entry: BookDto) => void;
}

/** Kontieren und buchen: vorausgefuellt aus gespeicherter Kontierung oder Vorschlag; gebucht wird erst nach der Bestaetigung. */
export function IncomingBookingForm({ id, dto, taxes, eInvoice, payments = null, onBooked }: Props) {
  const { view } = dto;
  const router = useRouter();
  const uid = useId();
  const gross = view.header.grossCents;
  const creditNote = view.docType === "CREDIT_NOTE";
  const accounts = payAccounts(dto, creditNote);
  const extras = suggestionExtras(dto, accounts);
  const saved = view.allocation.lines.length > 0;
  const hasSuggestion = view.suggestion.length > 0;
  const suggestionLines = (): AllocLineState[] => view.suggestion.map((l) => lineFromSource(l));
  const sourceLines = (): AllocLineState[] =>
    saved ? view.allocation.lines.map((l) => lineFromSource(l)) : hasSuggestion ? suggestionLines() : [{ ...emptyLine("", ""), net: gross === null ? "" : centsToInput(gross) }];
  const defaultWay: PayWay = extras.way ?? (PAID_ON_THE_SPOT.has(view.docType) ? "" : "OPEN");
  const sourceSig = JSON.stringify([saved ? view.allocation.lines : view.suggestion, saved, gross, defaultWay]);

  const [lines, setLines] = useState<AllocLineState[]>(sourceLines);
  const [edited, setEdited] = useState(false);
  const [fromSuggestion, setFromSuggestion] = useState(!saved && hasSuggestion);
  const [way, setWay] = useState<PayWay>(defaultWay);
  const [wayTouched, setWayTouched] = useState(false);
  const [bookingDate, setBookingDate] = useState("");
  /** Eigene Wahl der Bankzahlung; `undefined` = noch keine, dann gilt die Vorauswahl. */
  const [pickedPayment, setPickedPayment] = useState<string | null | undefined>(undefined);
  const bookWithPayment = useBookWithPayment(id);
  const [baseSig, setBaseSig] = useState(sourceSig);
  const [stale, setStale] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [busy, setBusy] = useState<"save" | "book" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [msg, setMsg] = useState<{ text: string; failed: boolean } | null>(null);
  // Sperre gegen einen zweiten Klick, bevor React den Knopf sperrt; der Dienst bucht ohnehin nur einmal.
  const lock = useRef(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const bookRef = useRef<HTMLButtonElement>(null);

  function adopt(next: AllocLineState[], suggested: boolean) {
    setLines(next);
    setFromSuggestion(suggested);
    setEdited(false);
    setStale(false);
    if (!wayTouched) setWay(defaultWay);
  }

  // Neue Daten vom Server (z. B. Kopfdaten gespeichert): uebernehmen, eigene Eingaben aber nie ueberschreiben.
  if (sourceSig !== baseSig) {
    setBaseSig(sourceSig);
    if (edited) setStale(true);
    else adopt(sourceLines(), !saved && hasSuggestion);
  }

  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);

  const single = lines.length === 1;
  const totals = totalsOf(lines, gross);
  const calcs = lines.map((l) => calcLine(l));
  const diffBad = totals.differenceCents !== null && totals.differenceCents !== 0;
  const lineError = calcs.some((c) => c.error !== null);
  const showDetails = detailsOpen || (single && (diffBad || lineError));
  const hints = formHints(lines, eInvoice ? taxes : null);
  // Fehlende oder abweichende Kontierung prueft das Formular selbst; hier zaehlen nur Gruende am Beleg.
  const blockers = view.blockers.filter((c) => c !== "ALLOCATION_MISSING" && c !== "ALLOCATION_SUM_MISMATCH");
  const catName = (key: string) => dto.categories.find((c) => c.key === key)?.name ?? key;
  const receiptRates = taxes.map((t) => t.rateBasisPoints);
  const wayAccount = accounts.find((a) => String(a.number) === way);
  const matches = payments?.matches ?? [];
  const paymentId = pickedPayment === undefined ? (payments?.preselected ?? null) : pickedPayment;
  const payment = matches.find((m) => m.transactionId === paymentId) ?? null;
  const wayOk = payment !== null || way === "OPEN" || (wayAccount !== undefined && !wayAccount.blockedVia);
  const viaBank = accounts.some((a) => a.blockedVia === "BANK");
  const viaCash = accounts.some((a) => a.blockedVia === "CASHBOOK");
  // Rest des Belegbruttos fuer die letzte Zeile, wenn alle anderen berechenbar sind.
  const others = calcs.slice(0, -1).map((c) => c.payableCents);
  const rest = gross === null || others.some((c) => c === null) ? null : gross - others.reduce<number>((s, c) => s + (c ?? 0), 0);
  const last = lines[lines.length - 1];
  const canFillRest = rest !== null && rest > 0 && last.taxCode !== "" && calcs[calcs.length - 1].payableCents !== rest;

  function change(next: AllocLineState[]) {
    setLines(next);
    setEdited(true);
    setMsg(null);
  }
  const update = (key: string, patch: Partial<AllocLineState>) => change(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  function onTaxCode(l: AllocLineState, taxCode: string, categoryKey = l.categoryKey) {
    const next = { ...l, categoryKey };
    // Eine Zeile deckt den ganzen Beleg: Netto und Steuer folgen dem Belegbrutto. Bei Aufteilung bleibt das Netto.
    if (single) change([lineForGross(next, taxCode, gross)]);
    else update(l.key, { categoryKey, taxCode, tax: "", taxTouched: false });
  }

  function onCategory(l: AllocLineState, categoryKey: string) {
    const def = dto.categories.find((c) => c.key === categoryKey)?.defaultTaxCode ?? null;
    const code = taxCodeForCategory(l.taxCode, def, receiptRates);
    if (code !== l.taxCode && dto.taxCodes.some((t) => t.code === code)) onTaxCode(l, code, categoryKey);
    else update(l.key, { categoryKey });
  }

  /** Eingabe fuer den Dienst oder Meldung; bei einer Zeile ohne „Zeile 1:“ davor. */
  function build() {
    const built = buildAllocationInput(lines);
    if (built.ok) return built.input;
    setMsg({ text: single ? built.error.replace(/^Zeile 1: /, "") : built.error.replace(/^Zeile/, "Teil"), failed: true });
    return null;
  }

  async function save() {
    const input = build();
    if (input === null || lock.current) return;
    lock.current = true;
    setBusy("save");
    setMsg(null);
    try {
      const r = await saveIncomingAllocationAction(id, input);
      if (r.ok) {
        setEdited(false);
        setFromSuggestion(false);
        setMsg({ text: "Gespeichert, noch nicht gebucht.", failed: false });
        router.refresh();
      } else setMsg({ text: r.error, failed: true });
    } catch {
      setMsg({ text: "Die Kontierung konnte nicht gespeichert werden.", failed: true });
    } finally {
      lock.current = false;
      setBusy(null);
    }
  }

  function askToBook() {
    if (build() === null) return;
    if (!wayOk) {
      setMsg({ text: "Bitte den Zahlweg wählen.", failed: true });
      return;
    }
    setMsg(null);
    setConfirming(true);
  }

  function cancel() {
    setConfirming(false);
    requestAnimationFrame(() => bookRef.current?.focus());
  }

  async function book() {
    const input = build();
    if (input === null || !wayOk || lock.current) return;
    lock.current = true;
    setBusy("book");
    setMsg(null);
    try {
      const r = payment ? { saved: false, ...(await bookWithPayment(payment, input)) } : await saveAndBookIncomingAction(id, input, bookInputFor(way, bookingDate));
      if (r.ok) {
        // Die Sperre bleibt: Bis die gebuchte Ansicht da ist, darf nichts mehr abgeschickt werden.
        onBooked(r.data);
        router.refresh();
        return;
      }
      if (r.saved) {
        setEdited(false);
        setFromSuggestion(false);
      }
      setMsg({ text: r.error, failed: true });
      router.refresh();
    } catch {
      setMsg({ text: "Keine Antwort vom Server. Bitte die Seite neu laden und nachsehen, ob der Beleg gebucht wurde.", failed: true });
    }
    lock.current = false;
    setBusy(null);
    setConfirming(false);
  }

  const locked = busy !== null || confirming;
  const nameOf = (field: string, i: number) => (single ? field : `${field} Teil ${i + 1}`);

  function categoryField(l: AllocLineState, i: number) {
    return (
      <div className={FIELD}>
        <span className={LABEL}>Kategorie</span>
        <CategoryPicker label={nameOf("Kategorie", i)} value={l.categoryKey} categories={dto.categories} disabled={locked} onChange={(key) => onCategory(l, key)} />
      </div>
    );
  }

  function taxField(l: AllocLineState, i: number) {
    const help = taxPlainHelp(l.taxCode);
    return (
      <div className={FIELD}>
        <label className={LABEL} htmlFor={`${uid}-tax-${i}`}>
          Umsatzsteuer
        </label>
        <select id={`${uid}-tax-${i}`} className={`${inputCls} w-full min-w-0`} aria-label={nameOf("Umsatzsteuer", i)} aria-describedby={help ? `${uid}-tax-help-${i}` : undefined} value={l.taxCode} onChange={(e) => onTaxCode(l, e.target.value)}>
          {l.taxCode === "" ? <option value="">Bitte wählen</option> : null}
          {dto.taxCodes.map((t) => (
            <option key={t.code} value={t.code}>
              {taxPlainLabel(t.code)}
            </option>
          ))}
        </select>
        {help ? (
          <p id={`${uid}-tax-help-${i}`} className="text-xs text-ink-muted">
            {help}
          </p>
        ) : null}
      </div>
    );
  }

  function amountFields(l: AllocLineState, i: number) {
    const c = calcs[i];
    const code = dto.taxCodes.find((t) => t.code === l.taxCode);
    const taxEditable = code !== undefined && !code.selfAssessed && (code.rateBasisPoints > 0 || code.directAmount);
    const taxValue = l.taxTouched ? l.tax : c.taxCents !== null ? centsToInput(c.taxCents) : "";
    return (
      <>
        <label className={FIELD}>
          <span className={LABEL}>Netto</span>
          <input className={`${inputCls} min-w-0 text-right`} inputMode="decimal" aria-label={nameOf("Netto", i)} value={l.net} onChange={(e) => update(l.key, { net: e.target.value })} />
        </label>
        <label className={FIELD}>
          <span className={LABEL}>Steuerbetrag</span>
          <input
            className={`${inputCls} min-w-0 text-right read-only:bg-well`}
            inputMode="decimal"
            aria-label={nameOf("Steuerbetrag", i)}
            value={taxEditable ? taxValue : code?.selfAssessed && c.taxCents !== null ? `${centsToInput(c.taxCents)} (selbst geschuldet)` : "0,00"}
            readOnly={!taxEditable}
            onChange={(e) => update(l.key, { tax: e.target.value, taxTouched: true })}
          />
        </label>
        <label className={`${FIELD} col-span-2`}>
          <span className={LABEL}>Buchungstext (optional)</span>
          <input className={inputCls} maxLength={200} aria-label={nameOf("Buchungstext", i)} value={l.text} onChange={(e) => update(l.key, { text: e.target.value })} />
        </label>
      </>
    );
  }

  // Ohne nicht abzugsfaehigen Teil laesst sich jede Bewirtungszeile 70/30 teilen; sonst waere schon geteilt.
  const canSplit = !lines.some((l) => l.categoryKey === ENTERTAINMENT_NON_DEDUCTIBLE_KEY);

  const unsaved = edited || fromSuggestion;
  const dateField = (
    <label className={`${FIELD} col-span-2`}>
      <span className={LABEL}>Buchungsdatum</span>
      <input type="date" className={`${inputCls} w-full sm:w-52`} aria-label="Buchungsdatum" value={bookingDate} onChange={(e) => setBookingDate(e.target.value)} />
      <span className="text-xs text-ink-muted">Leer lassen: Es gilt das Belegdatum{view.header.issueDay ? ` ${dayLabel(view.header.issueDay)}` : ""}.</span>
    </label>
  );

  return (
    <div className="space-y-4">
      {fromSuggestion && !edited ? (
        <p role="note" className="text-sm text-ink-soft">
          <span className={CHIP}>Vorschlag</span> {extras.reason ? `${extras.reason}. ` : lines.every((l) => l.categoryKey === FALLBACK_CATEGORY_KEY) ? "Die passende Kategorie ist noch nicht bekannt. " : "Aus dem Beleg und früheren Buchungen. "}
          Bitte prüfen, gebucht ist noch nichts.
        </p>
      ) : !saved && !hasSuggestion && !edited ? (
        <p role="note" className="text-sm text-ink-soft">
          Für diesen Beleg gibt es keinen Vorschlag. Bitte Kategorie und Umsatzsteuer wählen.
        </p>
      ) : null}
      {stale ? (
        <div role="note" className={`${NOTE} flex flex-wrap items-center gap-3`}>
          <span>Am Beleg hat sich etwas geändert. Die eigenen Eingaben sind noch da.</span>
          <Button variant="secondary" size="sm" disabled={locked} onClick={() => adopt(sourceLines(), !saved && hasSuggestion)}>
            Neuen Stand laden
          </Button>
        </div>
      ) : null}

      <fieldset disabled={locked} className="min-w-0 space-y-4">
        <legend className="sr-only">Kontierung</legend>
        {matches.length > 0 ? (
          <ReceiptPaymentChoice
            matches={matches}
            value={payment?.transactionId ?? null}
            onChange={(txId) => {
              setPickedPayment(txId);
              setMsg(null);
            }}
            noneLabel={matches.length === 1 ? "Nicht mit dieser Zahlung verknüpfen" : "Keine davon"}
          />
        ) : null}
        {single ? (
          <div className="grid grid-cols-1 gap-4">
            {categoryField(lines[0], 0)}
            {taxField(lines[0], 0)}
          </div>
        ) : (
          <ul className="space-y-3">
            {lines.map((l, i) => (
              <li key={l.key} className="space-y-3 rounded-md border border-rule p-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-medium text-ink">
                    Teil {i + 1}
                    {calcs[i].payableCents !== null ? <span className="font-normal tabular-nums text-ink-soft"> · {formatCents(calcs[i].payableCents ?? 0)} brutto</span> : null}
                  </h3>
                  <Button variant="danger-quiet" size="sm" aria-label={`Teil ${i + 1} entfernen`} onClick={() => change(lines.filter((x) => x.key !== l.key))}>
                    Entfernen
                  </Button>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="col-span-2 min-w-0">{categoryField(l, i)}</div>
                  <div className="col-span-2 min-w-0">{taxField(l, i)}</div>
                  {amountFields(l, i)}
                </div>
                {calcs[i].error ? (
                  <p role="alert" className="text-stamp">
                    {calcs[i].error}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {payment ? null : (
          <div className={FIELD}>
            <label className={LABEL} htmlFor={`${uid}-way`}>
              Zahlweg
            </label>
            <select
              id={`${uid}-way`}
              className={`${inputCls} w-full min-w-0`}
              aria-describedby={viaBank || viaCash ? `${uid}-way-help` : undefined}
              value={wayAccount || way === "OPEN" ? way : ""}
              onChange={(e) => {
                setWay(e.target.value);
                setWayTouched(true);
                setMsg(null);
              }}
            >
              {way === "OPEN" || wayAccount ? null : <option value="">Bitte wählen</option>}
              <option value="OPEN">{openWayLabel(creditNote)}</option>
              {accounts.map((a) => (
                <option key={a.number} value={a.number} disabled={!!a.blockedVia}>
                  {payAccountLabel(a, creditNote)}
                </option>
              ))}
            </select>
            {viaBank || viaCash ? (
              <p id={`${uid}-way-help`} className="text-xs text-ink-muted">
                {viaBank ? `Vom Bankkonto bezahlt? „${openWayLabel(creditNote)}“ wählen und den Umsatz im Bankabgleich zuordnen. ` : ""}
                {viaCash ? "Bar aus der Kasse bezahlt? Den Beleg im Kassenbuch erfassen." : ""}
              </p>
            ) : null}
          </div>
        )}

        <details open={showDetails} onToggle={(e) => setDetailsOpen(e.currentTarget.open)}>
          <summary className="w-fit cursor-pointer text-sm font-medium text-ink-soft hover:text-ink">Details{single ? `: Beträge, Text, ${payment ? "" : "Datum, "}aufteilen` : ": Datum"}</summary>
          <div className="mt-3 grid grid-cols-2 gap-3 border-l-2 border-rule pl-3">
            {single ? amountFields(lines[0], 0) : null}
            {single && calcs[0].error ? (
              <p role="alert" className="col-span-2 text-stamp">
                {calcs[0].error}
              </p>
            ) : null}
            {payment ? null : dateField}
            {single && lines[0].taxCode !== "" ? <p className="col-span-2 text-xs text-ink-muted">Steuerschlüssel in der Buchhaltung: {taxCodeLabel(lines[0].taxCode)}</p> : null}
            {hasSuggestion && (edited || !fromSuggestion) ? (
              <div className="col-span-2">
                <Button variant="quiet" size="sm" onClick={() => adopt(suggestionLines(), true)}>
                  Vorschlag übernehmen
                </Button>
              </div>
            ) : null}
            {single ? (
              <div className="col-span-2">
                <Button variant="secondary" size="sm" onClick={() => change([...lines, emptyLine("", lines[0].taxCode)])}>
                  Auf mehrere Kategorien aufteilen
                </Button>
              </div>
            ) : null}
          </div>
        </details>
        {!single ? (
          <Button variant="secondary" size="sm" disabled={lines.length >= 50} onClick={() => change([...lines, emptyLine("", lines[lines.length - 1].taxCode)])}>
            Teil hinzufügen
          </Button>
        ) : null}
      </fieldset>

      {hints.map((h) => (
        <div key={h} role="note" className={`${NOTE} space-y-2`}>
          <p>{HINT_TEXT[h]}</p>
          {h === "ENTERTAINMENT_UNSPLIT" && canSplit ? (
            <Button variant="secondary" size="sm" disabled={locked} onClick={() => change(lines.flatMap(splitEntertainmentLine))}>
              Bewirtung 70/30 aufteilen
            </Button>
          ) : null}
        </div>
      ))}
      {!single || diffBad ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role={diffBad ? "alert" : "status"} className={diffBad ? "font-medium text-stamp" : "text-ink-soft"}>
            {gross === null
              ? "Der Betrag des Belegs fehlt."
              : totals.sumCents === null
                ? `Beleg ${formatCents(gross)}, die Teile sind noch nicht vollständig.`
                : `Summe ${formatCents(totals.sumCents)} von ${formatCents(gross)} · Differenz ${formatCents(totals.differenceCents ?? 0)}${diffBad ? " (Buchen gesperrt)" : ""}`}
          </p>
          {canFillRest ? (
            <Button variant="secondary" size="sm" disabled={locked} onClick={() => change([...lines.slice(0, -1), lineForGross(last, last.taxCode, rest)])}>
              {single ? "An den Beleg anpassen" : `Rest ${formatCents(rest)} in Teil ${lines.length}`}
            </Button>
          ) : null}
        </div>
      ) : null}
      {blockers.length > 0 ? (
        <ul role="note" className={`${NOTE} space-y-1`}>
          {blockers.map((c) => (
            <li key={c}>{accountingErrorText(c)}</li>
          ))}
        </ul>
      ) : null}

      {confirming ? (
        <div
          role="group"
          aria-labelledby={`${uid}-sentence`}
          className="space-y-3 rounded-md border border-pen/40 bg-pen-wash p-3"
          onKeyDown={(e) => {
            if (e.key === "Escape" && busy === null) {
              e.preventDefault();
              cancel();
            }
            // Gehaltene Eingabetaste vom ersten Knopf darf nicht gleich bestaetigen.
            if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
          }}
        >
          <p id={`${uid}-sentence`} className="font-medium text-ink">
            {bookingSentence({ lines, way, accounts, creditNote, day: bookingDate || view.header.issueDay, categoryName: catName, ...(payment ? { payment: `vom ${paymentLabel(payment)}` } : {}) })}
          </p>
          <p className="text-xs text-ink-soft">Danach lässt sich die Buchung nur noch stornieren, nicht mehr ändern.</p>
          <div className="flex flex-wrap gap-2">
            <Button ref={confirmRef} variant="primary" disabled={busy !== null} onClick={() => void book()}>
              {busy === "book" ? "Wird gebucht …" : "Jetzt buchen"}
            </Button>
            <Button variant="quiet" disabled={busy !== null} onClick={cancel}>
              Abbrechen
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button ref={bookRef} variant="primary" disabled={busy !== null || diffBad || blockers.length > 0} onClick={askToBook}>
            {payment ? "Buchen und mit dieser Zahlung verknüpfen" : "Speichern und buchen"}
          </Button>
          {unsaved ? (
            <Button variant="quiet" disabled={busy !== null} onClick={() => void save()}>
              {busy === "save" ? "Speichern …" : "Nur speichern"}
            </Button>
          ) : null}
        </div>
      )}
      {msg ? (
        <p role={msg.failed ? "alert" : "status"} className={msg.failed ? "text-stamp" : "text-ink-soft"}>
          {msg.text}
        </p>
      ) : saved && !unsaved ? (
        <p className="text-ink-muted">Gespeichert, noch nicht gebucht.</p>
      ) : null}
    </div>
  );
}
