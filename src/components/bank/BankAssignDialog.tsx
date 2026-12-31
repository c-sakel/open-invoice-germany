"use client";

import { useRef, useState } from "react";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import { assignAction, loadAssignContextAction, searchIncomingAction } from "@/app/bankabgleich/accounting-actions";
import type { AssignContextDto, BankCatalogDto } from "./bank-accounting-core";
import type { AssignableIncomingHit } from "@/domain/accounting/bank/suggest-debit";
import {
  ASSIGN_LINE_KIND_LABELS,
  assignKindForDirection,
  assignKindsFor,
  categoryDirectionsFor,
  draftToLine,
  incomingReasonLabel,
  restAfter,
  restCents,
  type AssignLineDraft,
  type AssignLineKind,
  type BankRowView,
  type DebitSuggestionView,
} from "./bank-view";

interface Props {
  row: BankRowView;
  catalog: BankCatalogDto;
  /** Rueckruf nach erfolgreicher Zuordnung (Meldung); der Aufrufer laedt die Seite neu. */
  onDone: (message: string) => void;
  /** Vorbelegung (Tests). */
  initialLines?: AssignLineDraft[];
  initialContext?: AssignContextDto;
}

const toInput = (cents: number): string => (cents / 100).toFixed(2).replace(".", ",");
const dayFmt = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC" });

let lineCounter = 0;
const nextKey = (): string => `l${++lineCounter}`;

function receiptLine(s: DebitSuggestionView): AssignLineDraft {
  return {
    key: nextKey(),
    kind: "RECEIPT",
    amountInput: toInput(s.paymentCents),
    incomingInvoiceId: s.incomingInvoiceId,
    receiptTarget: s.target,
    ...(s.skontoCents > 0 ? { skontoInput: toInput(s.skontoCents) } : {}),
  };
}

function initialDrafts(row: BankRowView): AssignLineDraft[] {
  const rest = restCents(row);
  const first = row.debitSuggestions?.[0];
  if (first && row.kind !== "OWN_RETURN") return [receiptLine(first)];
  const rule = row.ruleSuggestion;
  if (rule) return [{ key: nextKey(), kind: "CATEGORY", amountInput: toInput(rest), categoryKey: rule.categoryKey, ...(rule.taxCode ? { taxCode: rule.taxCode } : {}) }];
  const learned = row.learnedSuggestion;
  if (learned) {
    const kind = assignKindForDirection(learned.categoryDirection);
    return [{ key: nextKey(), kind, amountInput: toInput(rest), categoryKey: learned.categoryKey, ...(learned.taxCode && kind === "CATEGORY" ? { taxCode: learned.taxCode } : {}) }];
  }
  return [{ key: nextKey(), kind: row.kind === "OWN_RETURN" ? "TRANSFER" : "CATEGORY", amountInput: toInput(rest) }];
}

/**
 * Zuordnung eines Umsatzes zu Belegen, Kategorien, Privat, Steuer, Umbuchung oder Kasse (mehrere Zeilen mit Rest).
 * Rechnungen an Kunden ordnet „Rechnung zuordnen“ zu. Je Dialogaufruf eine Idempotenz-Id (verstecktes Feld): ein
 * doppeltes Absenden bucht nur einmal. Der Server prueft Rest, Richtung, Periode und Geldkonto erneut.
 */
export function BankAssignDialog({ row, catalog, onDone, initialLines, initialContext }: Props) {
  const ref = useRef<ConfirmDialogHandle>(null);
  const [lines, setLines] = useState<AssignLineDraft[]>(() => initialLines ?? initialDrafts(row));
  const [context, setContext] = useState<AssignContextDto | null>(initialContext ?? null);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<AssignableIncomingHit[]>([]);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);

  const rest = restCents(row);
  const after = restAfter(rest, lines);
  const over = after < 0;
  const results = lines.map(draftToLine);
  const allValid = lines.length > 0 && results.every((r) => r.ok);
  const sum = results.reduce((s, r) => s + (r.ok ? r.cents : 0), 0);
  const kinds = assignKindsFor(row);
  const rule = row.ruleSuggestion ?? null;
  const learned = row.learnedSuggestion ?? null;

  async function open() {
    setIdempotencyKey(newUuid());
    setError(null);
    ref.current?.open();
    const r = await loadAssignContextAction(row.id);
    if (r.ok) setContext(r.data);
    else setError(r.error);
  }

  async function search() {
    setSearchMessage(null);
    const r = await searchIncomingAction(row.id, query);
    if (!r.ok) {
      setHits([]);
      setSearchMessage(r.error);
      return;
    }
    setHits(r.data);
    if (r.data.length === 0) setSearchMessage("Kein offener Beleg gefunden.");
  }

  function pickHit(lineKey: string, h: AssignableIncomingHit) {
    patch(lineKey, {
      kind: "RECEIPT",
      incomingInvoiceId: h.incomingInvoiceId,
      receiptTarget: h.target,
      amountInput: toInput(Math.min(h.openCents, Math.max(0, rest))),
      skontoInput: "",
    });
  }

  function patch(key: string, change: Partial<AssignLineDraft>) {
    setLines((cur) => cur.map((l) => (l.key === key ? { ...l, ...change } : l)));
  }

  function addLine() {
    const free = Math.max(0, after);
    setLines((cur) => [...cur, { key: nextKey(), kind: kinds[0] === "TRANSFER" ? "TRANSFER" : "CATEGORY", amountInput: toInput(free) }]);
  }

  async function submit() {
    const built = results.flatMap((r) => (r.ok ? [r.line] : []));
    if (built.length !== lines.length) return;
    setBusy(true);
    setError(null);
    try {
      const r = await assignAction(row.id, {
        expectedAllocatedCents: row.allocatedCents,
        idempotencyKey,
        assignments: built,
        ...(text.trim() !== "" ? { text: text.trim() } : {}),
      });
      if (r.ok) {
        ref.current?.close();
        onDone(r.data.replayed ? "Die Zuordnung war bereits gebucht." : `${r.data.assignments} Zuordnung(en) gebucht.`);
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

  function onKind(l: AssignLineDraft, kind: AssignLineKind) {
    const base: AssignLineDraft = { key: l.key, kind, amountInput: l.amountInput };
    if (kind === "RECEIPT" && row.debitSuggestions?.[0]) {
      const s = row.debitSuggestions[0];
      patch(l.key, { ...receiptLine(s), key: l.key, kind });
      return;
    }
    setLines((cur) => cur.map((x) => (x.key === l.key ? base : x)));
  }

  const taxSide = row.direction === "CRDT" ? "OUT" : "IN";
  const taxOptions = catalog.taxCodes.filter((t) => t.side === taxSide);

  return (
    <>
      <button type="button" onClick={() => void open()} className="text-sm font-medium text-pen underline hover:text-pen-strong">
        {row.kind === "OWN_RETURN" ? "Rückgabe zuordnen" : "Anders zuordnen"}
      </button>
      <ConfirmDialog
        ref={ref}
        title="Umsatz zuordnen"
        size="md"
        busy={busy}
        confirmLabel="Zuordnung buchen"
        confirmDisabled={!allValid || over || idempotencyKey === ""}
        onConfirm={() => void submit()}
        message={
          <div className="space-y-3">
            <input type="hidden" name="idempotencyKey" value={idempotencyKey} readOnly />
            <p>
              Betrag {formatCents(row.amountCents, row.currency)} · bereits zugeordnet {formatCents(row.allocatedCents, row.currency)} ·{" "}
              <strong>Frei: {formatCents(rest, row.currency)}</strong>
            </p>
            {context?.moneyAccountMissing && (
              <p role="alert" className="rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-seal">
                Für das Bankkonto dieses Umsatzes ist kein Geldkonto hinterlegt. Die Zuordnung wird abgelehnt, bis in den Einstellungen unter Geldkonten die IBAN eingetragen ist.
              </p>
            )}
            {rule && (
              <p className="text-xs text-ink-muted">
                Vorschlag der Regel „{rule.ruleName}“: Kategorie {rule.categoryName}
                {rule.autoBook ? " (Autobuchung aktiv)" : ""}. Gebucht wird erst nach Ihrer Bestätigung.
              </p>
            )}
            {learned && (
              <p className="text-xs text-ink-muted">
                Vorschlag: Kategorie {learned.categoryName}, {learned.reason}. Gebucht wird erst nach Ihrer Bestätigung.
              </p>
            )}
            <ul className="space-y-3">
              {lines.map((l, i) => {
                const categories = (context?.categories ?? []).filter((c) => categoryDirectionsFor(l.kind).includes(c.direction));
                const res = results[i];
                const lineCents = res?.ok === true ? res.cents : null;
                const counterparts = (context?.counterparts ?? []).filter((c) => lineCents === null || c.amountCents === lineCents);
                return (
                  <li key={l.key} className="space-y-2 rounded-md border border-rule p-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label={`Art der Zuordnung ${i + 1}`}
                        value={l.kind}
                        onChange={(e) => onKind(l, e.target.value as AssignLineKind)}
                        className="rounded-md border border-rule-strong bg-paper px-2 py-1 text-sm"
                      >
                        {kinds.map((k) => (
                          <option key={k} value={k}>
                            {ASSIGN_LINE_KIND_LABELS[k]}
                          </option>
                        ))}
                      </select>
                      <input
                        aria-label={`Betrag ${i + 1}`}
                        inputMode="decimal"
                        value={l.amountInput}
                        onChange={(e) => patch(l.key, { amountInput: e.target.value })}
                        className="w-28 rounded-md border border-rule-strong bg-paper px-2 py-1 text-right text-sm"
                      />
                      {lines.length > 1 && (
                        <button type="button" onClick={() => setLines((cur) => cur.filter((x) => x.key !== l.key))} className="text-xs text-ink-muted underline">
                          Entfernen
                        </button>
                      )}
                    </div>
                    {l.kind === "RECEIPT" && (
                      <div className="space-y-1">
                        <select
                          aria-label={`Beleg ${i + 1}`}
                          value={l.incomingInvoiceId ?? ""}
                          onChange={(e) => {
                            const s = (row.debitSuggestions ?? []).find((x) => x.incomingInvoiceId === e.target.value);
                            const h = hits.find((x) => x.incomingInvoiceId === e.target.value);
                            if (s) patch(l.key, { ...receiptLine(s), key: l.key });
                            else if (h) pickHit(l.key, h);
                          }}
                          className="w-full rounded-md border border-rule-strong bg-paper px-2 py-1 text-sm"
                        >
                          <option value="">Beleg wählen</option>
                          {(row.debitSuggestions ?? []).map((s) => (
                            <option key={s.incomingInvoiceId} value={s.incomingInvoiceId}>
                              {s.number ?? "ohne Nummer"} · {s.supplierName ?? "Lieferant unbekannt"} · offen {formatCents(s.openCents, row.currency)} ·{" "}
                              {s.reasons.map(incomingReasonLabel).join(", ")}
                            </option>
                          ))}
                          {hits
                            .filter((h) => !(row.debitSuggestions ?? []).some((s) => s.incomingInvoiceId === h.incomingInvoiceId))
                            .map((h) => (
                              <option key={h.incomingInvoiceId} value={h.incomingInvoiceId}>
                                {h.number ?? "ohne Nummer"} · {h.supplierName ?? "Lieferant unbekannt"} · offen {formatCents(h.openCents, row.currency)} (Suche)
                              </option>
                            ))}
                        </select>
                        <div className="flex gap-2">
                          <input
                            aria-label="Beleg suchen"
                            placeholder="Belegnummer, Lieferant oder Betrag"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void search();
                              }
                            }}
                            className="min-w-0 flex-1 rounded-md border border-rule-strong bg-paper px-2 py-1 text-sm"
                          />
                          <button type="button" onClick={() => void search()} className="rounded-md border border-rule-strong px-3 py-1 text-sm hover:bg-paper">
                            Suchen
                          </button>
                        </div>
                        {searchMessage && <p className="text-xs text-ink-muted">{searchMessage}</p>}
                        {l.receiptTarget === "INCOMING_PAYMENT" && (
                          <label className="flex items-center gap-2 text-xs">
                            Skonto-Abzug
                            <input
                              aria-label={`Skonto ${i + 1}`}
                              inputMode="decimal"
                              value={l.skontoInput ?? ""}
                              onChange={(e) => patch(l.key, { skontoInput: e.target.value })}
                              className="w-24 rounded-md border border-rule-strong bg-paper px-2 py-1 text-right text-sm"
                            />
                          </label>
                        )}
                        {l.receiptTarget === "INCOMING_PAID" && <p className="text-xs text-ink-muted">Der Beleg wird mit diesem Betrag sofort als bezahlt gebucht.</p>}
                      </div>
                    )}
                    {(l.kind === "CATEGORY" || l.kind === "PRIVATE" || l.kind === "TAX" || l.kind === "TRANSFER") && (
                      <div className="space-y-2">
                        <select
                          aria-label={`Kategorie ${i + 1}`}
                          value={l.categoryKey ?? ""}
                          onChange={(e) => patch(l.key, { categoryKey: e.target.value })}
                          className="w-full rounded-md border border-rule-strong bg-paper px-2 py-1 text-sm"
                        >
                          <option value="">Kategorie wählen</option>
                          {categories.map((c) => (
                            <option key={c.key} value={c.key}>
                              {c.name}
                              {rule?.categoryKey === c.key ? " (Vorschlag der Regel)" : ""}
                              {c.receiptRequired ? " · Beleg erforderlich" : ""}
                            </option>
                          ))}
                        </select>
                        {context !== null && categories.length === 0 && <p className="text-xs text-ink-muted">Keine passende Kategorie für diese Richtung.</p>}
                        {l.kind === "CATEGORY" && (
                          <select
                            aria-label={`Steuerschlüssel ${i + 1}`}
                            value={l.taxCode ?? ""}
                            onChange={(e) => patch(l.key, { taxCode: e.target.value })}
                            className="w-full rounded-md border border-rule-strong bg-paper px-2 py-1 text-sm"
                          >
                            <option value="">Standard der Kategorie</option>
                            {taxOptions.map((t) => (
                              <option key={t.code} value={t.code}>
                                {t.code} ({(t.rateBasisPoints / 100).toLocaleString("de-DE")} %)
                              </option>
                            ))}
                          </select>
                        )}
                        {l.kind === "TRANSFER" && (
                          <select
                            aria-label={`Gegenumsatz ${i + 1}`}
                            value={l.counterpartTransactionId ?? ""}
                            onChange={(e) => patch(l.key, { counterpartTransactionId: e.target.value })}
                            className="w-full rounded-md border border-rule-strong bg-paper px-2 py-1 text-sm"
                          >
                            <option value="">Ohne Gegenumsatz (Gegenseite folgt später)</option>
                            {counterparts.map((c) => (
                              <option key={c.id} value={c.id}>
                                {dayFmt.format(new Date(c.bookingDate))} · {formatCents(c.amountCents, row.currency)} · {c.accountIbanMasked}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    )}
                    {l.kind === "CASH" && (
                      <select
                        aria-label={`Kassenbuch ${i + 1}`}
                        value={l.cashBookId ?? ""}
                        onChange={(e) => patch(l.key, { cashBookId: e.target.value })}
                        className="w-full rounded-md border border-rule-strong bg-paper px-2 py-1 text-sm"
                      >
                        <option value="">Kassenbuch wählen</option>
                        {catalog.cashBooks.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    )}
                    {res !== undefined && !res.ok && l.amountInput.trim() !== "" && <p className="text-xs text-ink-muted">{res.error}</p>}
                  </li>
                );
              })}
            </ul>
            <button type="button" onClick={addLine} className="text-sm font-medium text-pen underline">
              Zeile hinzufügen
            </button>
            <p aria-live="polite" className="text-sm">
              Summe {formatCents(sum, row.currency)} · <strong>Rest {formatCents(Math.max(0, after), row.currency)}</strong>
            </p>
            {over && (
              <p role="alert" className="text-sm text-stamp">
                Die Summe ({formatCents(sum, row.currency)}) übersteigt den freien Betrag. Überschüsse werden nie gebucht.
              </p>
            )}
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-ink-soft">Buchungstext (optional)</span>
              <input value={text} maxLength={200} onChange={(e) => setText(e.target.value)} className="w-full rounded-md border border-rule-strong bg-paper px-2 py-1 text-sm" />
            </label>
            {error && (
              <p role="alert" className="text-sm text-stamp">
                {error}
              </p>
            )}
          </div>
        }
      />
    </>
  );
}
