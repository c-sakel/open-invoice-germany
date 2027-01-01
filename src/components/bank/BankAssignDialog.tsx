"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { assignAction, loadAssignContextAction } from "@/app/bankabgleich/accounting-actions";
import { CategoryPicker } from "@/components/accounting/CategoryPicker";
import { taxPlainHelp, taxPlainLabel } from "@/components/incoming/incoming-booking-ui";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { FX_DIFFERENCE_MAX_BP } from "@/domain/accounting/constants";
import { withinFxTolerance } from "@/domain/accounting/incoming/fx-amounts";
import { AmountText } from "./AmountText";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import type { AssignContextDto, AssignResultDto, BankCatalogDto } from "./bank-accounting-core";
import { ReceiptPicker, type ReceiptChoice } from "./ReceiptPicker";
import { ReceiptUpload } from "./ReceiptUpload";
import {
  ASSIGN_KIND_TEXT,
  assignKindForDirection,
  assignKindsFor,
  categoryDirectionsFor,
  counterpartyLabel,
  draftToLine,
  fxGapCents,
  restAfter,
  restCents,
  type AssignLineDraft,
  type AssignLineKind,
  type BankRowView,
} from "./bank-view";

interface Props {
  row: BankRowView;
  catalog: BankCatalogDto;
  triggerLabel?: string;
  /** Geldeingang: der Weg „Kunde hat eine Rechnung bezahlt“ (eigener Dialog). */
  onMatchInvoice?: () => void;
  /** Rueckruf nach erfolgreicher Zuordnung (Meldung); der Aufrufer laedt die Seite neu. */
  onDone: (message: string) => void;
  /** Vorbelegung (Tests): beginnt beim zweiten Schritt. */
  initialLines?: AssignLineDraft[];
  initialContext?: AssignContextDto;
}

const FIELD = "w-full rounded-md border border-rule-strong bg-paper px-2 py-1.5 text-sm";
const LABEL = "mb-1 block font-medium text-ink-soft";
const CARD = "block w-full rounded-md border border-rule-strong px-3 py-2 text-left hover:border-pen hover:bg-pen-wash";
/** Eigenbeleg: nie Vorsteuer (§ 15 UStG). */
const NO_INPUT_TAX = "NO_VST";

const toInput = (cents: number): string => (cents / 100).toFixed(2).replace(".", ",");
const dayFmt = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC" });

let lineCounter = 0;
const nextKey = (): string => `l${++lineCounter}`;

function doneMessage(d: AssignResultDto): string {
  if (d.replayed) return "Die Zuordnung war bereits gebucht.";
  if (d.ownReceipt?.problem) return `Gebucht, aber der Eigenbeleg fehlt: ${d.ownReceipt.problem} Er lässt sich unter „Belege fehlen“ nachholen.`;
  if (d.ownReceipt?.reference) return `Gebucht, Eigenbeleg ${d.ownReceipt.reference} ist angelegt.`;
  return d.receiptMissing ? "Gebucht. Der Beleg fehlt noch und steht unter „Belege fehlen“." : "Gebucht.";
}

/**
 * Umsatz zuordnen in zwei Schritten: erst „Wofür war die Zahlung?“, dann nur die Felder dieser Antwort. Aufteilen, anderer
 * Betrag und Buchungstext sind eingeklappt. Je Dialogaufruf eine Idempotenz-Id: ein doppeltes Absenden bucht nur einmal. Der
 * Server prueft Rest, Richtung, Periode und Geldkonto erneut.
 */
export function BankAssignDialog({ row, catalog, triggerLabel = "Ändern", onMatchInvoice, onDone, initialLines, initialContext }: Props) {
  const ref = useRef<ConfirmDialogHandle>(null);
  const router = useRouter();
  const rest = restCents(row);
  const kinds = assignKindsFor(row).filter((k) => k !== "CASH" || catalog.cashBooks.length > 0);
  const [lines, setLines] = useState<AssignLineDraft[]>(initialLines ?? []);
  const [split, setSplit] = useState(initialLines !== undefined);
  const [context, setContext] = useState<AssignContextDto | null>(initialContext ?? null);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [text, setText] = useState("");
  const [noReceipt, setNoReceipt] = useState(false);
  const [payee, setPayee] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const categoriesOf = (kind: AssignLineKind) => (context?.categories ?? []).filter((c) => categoryDirectionsFor(kind).includes(c.direction));
  /** Gibt es fuer die Antwort nur eine Kategorie (z. B. Umbuchung), braucht niemand sie auszuwaehlen. */
  const complete = (l: AssignLineDraft): AssignLineDraft => {
    const only = l.kind === "CATEGORY" ? [] : categoriesOf(l.kind);
    return l.categoryKey || only.length !== 1 ? l : { ...l, categoryKey: only[0]!.key };
  };
  const effective = lines.map(complete);
  const first = effective[0];
  const firstCategory = context?.categories.find((c) => c.key === first?.categoryKey);
  const asksReceipt = !split && first?.kind === "CATEGORY" && row.direction === "DBIT" && firstCategory?.receiptRequired === true;
  const ownReceipt = asksReceipt && noReceipt;
  const after = restAfter(rest, effective);
  const over = after < 0;
  const results = effective.map((l) => draftToLine(ownReceipt ? { ...l, taxCode: firstCategory?.defaultTaxCode ? NO_INPUT_TAX : "" } : l));
  const ready = lines.length > 0 && results.every((r) => r.ok) && !over && (!ownReceipt || (payee.trim() !== "" && reason.trim().length >= 10));

  /** Startwerte je Antwort: passender Beleg, Regel oder Gelerntes; sonst leer ueber den ganzen freien Betrag. */
  function draftFor(kind: AssignLineKind, cents: number, key = nextKey()): AssignLineDraft {
    const base: AssignLineDraft = { key, kind, amountInput: toInput(cents) };
    const receipt = row.debitSuggestions?.[0];
    if (kind === "RECEIPT") return receipt ? { ...base, ...receiptPatch(receipt, cents) } : base;
    const rule = row.ruleSuggestion;
    if (kind === "CATEGORY" && rule) return { ...base, categoryKey: rule.categoryKey, ...(rule.taxCode ? { taxCode: rule.taxCode } : {}) };
    const learned = row.learnedSuggestion;
    if (learned && assignKindForDirection(learned.categoryDirection) === kind) {
      return { ...base, categoryKey: learned.categoryKey, ...(learned.taxCode && kind === "CATEGORY" ? { taxCode: learned.taxCode } : {}) };
    }
    return base;
  }

  function receiptPatch(c: ReceiptChoice, free: number): Pick<AssignLineDraft, "incomingInvoiceId" | "receiptTarget" | "amountInput" | "skontoInput" | "fxOpenCents" | "fxSettled"> {
    // Fremdwaehrung: Die Bank rechnet anders um als der Beleg. Ein aehnlicher Betrag bezahlt ihn ganz.
    const fx = c.original !== undefined && !c.skontoCents && withinFxTolerance(c.openCents, free, FX_DIFFERENCE_MAX_BP);
    return {
      incomingInvoiceId: c.incomingInvoiceId,
      receiptTarget: c.target,
      amountInput: toInput(fx ? free : c.paymentCents ?? Math.min(c.openCents, Math.max(0, free))),
      skontoInput: c.skontoCents ? toInput(c.skontoCents) : "",
      fxOpenCents: c.original ? c.openCents : undefined,
      fxSettled: fx,
    };
  }

  function restart() {
    setLines(kinds.length === 1 ? [draftFor(kinds[0]!, rest)] : []);
    setSplit(false);
    setNoReceipt(false);
    setText("");
    setReason("");
    setPayee(row.counterpartyName ?? "");
    setError(null);
  }

  async function open() {
    restart();
    setIdempotencyKey(newUuid());
    ref.current?.open();
    try {
      const r = await loadAssignContextAction(row.id);
      if (r.ok) setContext(r.data);
      else setError(r.error);
    } catch {
      setError("Die Kategorien konnten nicht geladen werden. Bitte den Dialog noch einmal öffnen.");
    }
  }

  const patch = (key: string, change: Partial<AssignLineDraft>) => setLines((cur) => cur.map((l) => (l.key === key ? { ...l, ...change } : l)));

  async function submit() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const r = await assignAction(
        row.id,
        {
          expectedAllocatedCents: row.allocatedCents,
          idempotencyKey,
          assignments: results.flatMap((x) => (x.ok ? [x.line] : [])),
          ...(text.trim() !== "" ? { text: text.trim() } : {}),
        },
        ownReceipt ? { payee: payee.trim(), reason: reason.trim() } : undefined,
      );
      if (r.ok) {
        ref.current?.close();
        onDone(doneMessage(r.data));
      } else {
        // Nichts geschrieben: neuer Schluessel fuer den naechsten Versuch (eine Aenderung am Inhalt waere sonst ein Konflikt).
        setIdempotencyKey(newUuid());
        setError(r.error);
      }
    } catch {
      // Unklar, ob geschrieben wurde: derselbe Schluessel, der Server erkennt die Wiederholung.
      setError("Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.");
    } finally {
      setBusy(false);
    }
  }

  const textOf = (k: AssignLineKind) => ASSIGN_KIND_TEXT[k][row.direction === "CRDT" ? "in" : "out"];
  const taxOptions = catalog.taxCodes.filter((t) => t.side === (row.direction === "CRDT" ? "OUT" : "IN"));

  function receiptFields(l: AssignLineDraft, i: number) {
    return (
      <div className="space-y-3">
        <ReceiptPicker
          transactionId={row.id}
          currency={row.currency}
          suggestions={row.debitSuggestions ?? []}
          value={l.incomingInvoiceId}
          name={`beleg-${row.id}-${i}`}
          onPick={(c) => patch(l.key, receiptPatch(c, rest))}
        />
        {l.incomingInvoiceId && fxGapCents(l) !== 0 ? (
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-pen" checked={l.fxSettled ?? false} onChange={(e) => patch(l.key, { fxSettled: e.target.checked })} />
            <span>Damit ist der Beleg vollständig bezahlt (<AmountText text={formatCents(Math.abs(fxGapCents(l)))} /> Kursdifferenz)</span>
          </label>
        ) : null}
        {!split ? (
          <div className="space-y-1">
            <p className="text-xs text-ink-muted">Noch nicht dabei?</p>
            <ReceiptUpload creditNote={row.direction === "CRDT"} disabled={busy} onUploaded={(id) => router.push(receiptHref(id))} />
          </div>
        ) : null}
        {l.receiptTarget === "INCOMING_PAID" && l.incomingInvoiceId ? (
          <p className="text-xs text-ink-soft">
            Dieser Beleg ist noch nicht gebucht. „Jetzt buchen“ nimmt die Kategorie, die am Beleg gespeichert ist.{" "}
            <AllowedLink href={receiptHref(l.incomingInvoiceId)} className="font-medium text-pen underline">
              Beleg zuerst ansehen
            </AllowedLink>
          </p>
        ) : null}
        {l.receiptTarget === "INCOMING_PAYMENT" && (split || l.skontoInput || after > 0) ? (
          <label className="flex items-center gap-2">
            <span className="font-medium text-ink-soft">Skonto-Abzug</span>
            <input aria-label={lineLabel("Skonto", i)} inputMode="decimal" value={l.skontoInput ?? ""} onChange={(e) => patch(l.key, { skontoInput: e.target.value })} className={`${FIELD} max-w-28 text-right`} />
          </label>
        ) : null}
      </div>
    );
  }

  const receiptHref = (id: string) => `/eingang/${encodeURIComponent(id)}?zahlung=${encodeURIComponent(row.id)}`;
  const lineLabel = (what: string, i: number) => (lines.length > 1 ? `${what} ${i + 1}` : what);

  function categoryFields(l: AssignLineDraft, i: number) {
    const categories = categoriesOf(l.kind);
    const chosen = categories.find((c) => c.key === l.categoryKey);
    const cents = results[i]?.ok === true ? results[i].cents : null;
    const counterparts = (context?.counterparts ?? []).filter((c) => cents === null || c.amountCents === cents);
    const learned = row.learnedSuggestion;
    const taxCode = l.taxCode || chosen?.defaultTaxCode || "";
    return (
      <div className="space-y-3">
        {context === null ? (
          <p className="text-ink-muted">Kategorien werden geladen …</p>
        ) : categories.length === 0 ? (
          <p className="text-ink-muted">Keine passende Kategorie für diese Richtung.</p>
        ) : l.kind !== "CATEGORY" && categories.length === 1 ? (
          <p>
            Wird gebucht als <strong>{categories[0]!.name}</strong>.
          </p>
        ) : (
          <div>
            <span className={LABEL}>Kategorie</span>
            <CategoryPicker
              label={lineLabel("Kategorie", i)}
              value={l.categoryKey ?? ""}
              onChange={(key) => patch(l.key, { categoryKey: key, taxCode: "" })}
              categories={categories}
              hints={Object.fromEntries(categories.flatMap((c) => (c.receiptRequired ? [[c.key, "Beleg erforderlich"]] : [])))}
            />
            {row.ruleSuggestion && row.ruleSuggestion.categoryKey === l.categoryKey ? (
              <p className="mt-1 text-xs text-ink-muted">Vorschlag der Regel „{row.ruleSuggestion.ruleName}“</p>
            ) : learned && learned.categoryKey === l.categoryKey ? (
              <p className="mt-1 text-xs text-ink-muted">Vorschlag {learned.reason}</p>
            ) : null}
          </div>
        )}
        {l.kind === "CATEGORY" && chosen && !(ownReceipt && i === 0) ? (
          <label className="block">
            <span className={LABEL}>Umsatzsteuer</span>
            <select aria-label={lineLabel("Umsatzsteuer", i)} value={l.taxCode ?? ""} onChange={(e) => patch(l.key, { taxCode: e.target.value })} className={FIELD}>
              <option value="">{chosen.defaultTaxCode ? `Wie üblich: ${taxPlainLabel(chosen.defaultTaxCode)}` : "Wie üblich: keine"}</option>
              {taxOptions.map((t) => (
                <option key={t.code} value={t.code}>
                  {taxPlainLabel(t.code)}
                </option>
              ))}
            </select>
            {taxPlainHelp(taxCode) ? <span className="mt-1 block text-xs text-ink-muted">{taxPlainHelp(taxCode)}</span> : null}
          </label>
        ) : null}
        {l.kind === "TRANSFER" ? (
          <label className="block">
            <span className={LABEL}>Gegenbuchung auf dem anderen Konto</span>
            <select aria-label={lineLabel("Gegenbuchung", i)} value={l.counterpartTransactionId ?? ""} onChange={(e) => patch(l.key, { counterpartTransactionId: e.target.value })} className={FIELD}>
              <option value="">Noch nicht da, folgt später</option>
              {counterparts.map((c) => (
                <option key={c.id} value={c.id}>
                  {dayFmt.format(new Date(c.bookingDate))} · <AmountText text={formatCents(c.amountCents, row.currency)} /> · {c.accountIbanMasked}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
    );
  }

  function fieldsOf(l: AssignLineDraft, i: number) {
    if (l.kind === "RECEIPT") return receiptFields(l, i);
    if (l.kind !== "CASH") return categoryFields(l, i);
    return (
      <label className="block">
        <span className={LABEL}>Kasse</span>
        <select aria-label={lineLabel("Kasse", i)} value={l.cashBookId ?? ""} onChange={(e) => patch(l.key, { cashBookId: e.target.value })} className={FIELD}>
          <option value="">Bitte wählen</option>
          {catalog.cashBooks.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
    );
  }

  const receiptChoice = (
    <fieldset className="space-y-2">
      <legend className={LABEL}>Gibt es einen Beleg?</legend>
      <label className="flex items-start gap-2">
        <input type="radio" name={`belegfrage-${row.id}`} className="mt-1 accent-pen" checked={!noReceipt} onChange={() => setNoReceipt(false)} />
        <span>Ja, reiche ich nach. Die Buchung steht bis dahin unter „Belege fehlen“.</span>
      </label>
      <label className="flex items-start gap-2">
        <input type="radio" name={`belegfrage-${row.id}`} className="mt-1 accent-pen" checked={noReceipt} onChange={() => setNoReceipt(true)} />
        <span>Nein, es gibt keinen. Stattdessen einen Eigenbeleg anlegen.</span>
      </label>
      {ownReceipt ? (
        <div className="space-y-3 border-l-2 border-rule pl-3">
          <label className="block">
            <span className={LABEL}>Bezahlt an</span>
            <input value={payee} maxLength={100} onChange={(e) => setPayee(e.target.value)} className={FIELD} />
          </label>
          <label className="block">
            <span className={LABEL}>Warum gibt es keinen Beleg? (mindestens 10 Zeichen)</span>
            <textarea value={reason} maxLength={500} rows={2} onChange={(e) => setReason(e.target.value)} className={FIELD} />
          </label>
          <p className="text-xs text-ink-muted">Mit einem Eigenbeleg gibt es keine Umsatzsteuer vom Finanzamt zurück. Der ganze Betrag zählt als Ausgabe.</p>
        </div>
      ) : null}
    </fieldset>
  );

  const details = (
    <div className="space-y-4">
      {!split && first ? (
        <>
          <div className="flex items-center justify-between gap-3">
            <p className="font-medium text-ink">{ASSIGN_KIND_TEXT[first.kind].label}</p>
            {kinds.length > 1 ? (
              <button type="button" onClick={restart} className="text-sm font-medium text-pen underline hover:text-pen-strong">
                Andere Auswahl
              </button>
            ) : null}
          </div>
          {fieldsOf(first, 0)}
          {asksReceipt ? receiptChoice : null}
          {after > 0 && results[0]?.ok ? <p className="tabular text-ink-soft">{formatCents(after, row.currency)} der Zahlung bleiben offen.</p> : null}
        </>
      ) : (
        <>
          <ul className="space-y-3">
            {effective.map((l, i) => {
              const res = results[i]!;
              return (
                <li key={l.key} className="space-y-3 rounded-[var(--radius-control)] bg-well/60 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <select aria-label={`Art der Zuordnung ${i + 1}`} value={l.kind} onChange={(e) => setLines(lines.map((x) => (x.key === l.key ? { key: l.key, kind: e.target.value as AssignLineKind, amountInput: l.amountInput } : x)))} className={`${FIELD} min-w-0 flex-1`}>
                      {kinds.map((k) => (
                        <option key={k} value={k}>
                          {ASSIGN_KIND_TEXT[k].label}
                        </option>
                      ))}
                    </select>
                    <input aria-label={`Betrag ${i + 1}`} inputMode="decimal" value={l.amountInput} onChange={(e) => patch(l.key, { amountInput: e.target.value })} className={`${FIELD} max-w-28 text-right`} />
                  </div>
                  {fieldsOf(l, i)}
                  {!res.ok && l.amountInput.trim() !== "" ? <p className="text-xs text-ink-muted">{res.error}</p> : null}
                  {lines.length > 1 ? (
                    <button type="button" onClick={() => setLines(lines.filter((x) => x.key !== l.key))} className="text-xs text-ink-muted underline">
                      Teil {i + 1} entfernen
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <Button variant="secondary" size="sm" onClick={() => setLines([...lines, { key: nextKey(), kind: kinds.includes("CATEGORY") ? "CATEGORY" : kinds[0]!, amountInput: toInput(Math.max(0, after)) }])}>
            Teil hinzufügen
          </Button>
          <p aria-live="polite">
            Zugeordnet <AmountText text={formatCents(rest - after, row.currency)} /> · <strong className="tabular">Bleibt offen: {formatCents(Math.max(0, after), row.currency)}</strong>
          </p>
        </>
      )}
      {over ? (
        <p role="alert" className="text-stamp">
          Die Summe übersteigt den freien Betrag von <AmountText text={formatCents(rest, row.currency)} />.
        </p>
      ) : null}
      <details>
        <summary className="w-fit cursor-pointer font-medium text-ink-soft hover:text-ink">{split ? "Buchungstext" : "Aufteilen, Betrag oder Text ändern"}</summary>
        <div className="mt-3 space-y-3">
          {!split ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setNoReceipt(false);
                setSplit(true);
              }}
            >
              Aufteilen oder Betrag ändern
            </Button>
          ) : null}
          <label className="block">
            <span className={LABEL}>Buchungstext (optional)</span>
            <input value={text} maxLength={200} onChange={(e) => setText(e.target.value)} className={FIELD} />
          </label>
        </div>
      </details>
    </div>
  );

  return (
    <>
      <Button variant="secondary" size="sm" className="max-lg:min-h-10 max-lg:flex-1" onClick={() => void open()}>
        {triggerLabel}
      </Button>
      <ConfirmDialog
        ref={ref}
        title={lines.length === 0 ? "Wofür war die Zahlung?" : "Zahlung zuordnen"}
        size="md"
        busy={busy}
        hideConfirm={lines.length === 0}
        confirmLabel="Jetzt buchen"
        confirmDisabled={!ready || idempotencyKey === ""}
        onConfirm={() => void submit()}
        message={
          <div className="space-y-4">
            <input type="hidden" name="idempotencyKey" value={idempotencyKey} readOnly />
            <div>
              <p className="flex justify-between gap-3 font-medium text-ink">
                <span className="min-w-0 [overflow-wrap:anywhere]">{counterpartyLabel(row)}</span>
                <span className="tabular shrink-0 tabular-nums">{formatCents(row.amountCents, row.currency)}</span>
              </p>
              {row.allocatedCents > 0 ? <p className="tabular">Davon noch offen: {formatCents(rest, row.currency)}</p> : null}
            </div>
            {context?.moneyAccountMissing ? (
              <p role="alert" className="rounded-md bg-seal-tint/12 px-3 py-2 text-seal">
                Für dieses Bankkonto ist kein Geldkonto hinterlegt. Buchen geht erst, wenn in den Einstellungen unter Geldkonten die IBAN eingetragen ist.
              </p>
            ) : null}
            {lines.length === 0 ? (
              <ul className="space-y-2">
                {onMatchInvoice ? (
                  <li>
                    <button
                      type="button"
                      className={CARD}
                      onClick={() => {
                        ref.current?.close();
                        onMatchInvoice();
                      }}
                    >
                      <span className="block font-medium text-ink">Kunde hat bezahlt</span>
                      <span className="block text-xs text-ink-muted">Eine oder mehrere eigene Rechnungen auswählen</span>
                    </button>
                  </li>
                ) : null}
                {kinds.map((k) => (
                  <li key={k}>
                    <button type="button" className={CARD} onClick={() => setLines([draftFor(k, rest)])}>
                      <span className="block font-medium text-ink">{ASSIGN_KIND_TEXT[k].label}</span>
                      <span className="block text-xs text-ink-muted">{textOf(k)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              details
            )}
            {error ? (
              <p role="alert" className="text-stamp">
                {error}
              </p>
            ) : null}
          </div>
        }
      />
    </>
  );
}
