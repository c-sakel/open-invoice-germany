"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { acceptProposalsAction } from "@/app/bankabgleich/accounting-actions";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { formatCents } from "@/lib/money";
import { BankTransactionRow, type Exec } from "./BankTransactionRow";
import type { BankCatalogDto } from "./bank-accounting-core";
import { preselected, proposalText, selectable, type BankRowView } from "./bank-view";

export const BANK_TAB_LABELS = { REVIEW: "Vorschlag prüfen", OPEN: "Offen", DONE: "Erledigt", ALL: "Alle" } as const;
export type BankTabKey = keyof typeof BANK_TAB_LABELS;

export const BANK_DIRECTION_LABELS = { ALL: "Alle", CRDT: "Eingänge", DBIT: "Ausgänge" } as const;
export type BankDirectionKey = keyof typeof BANK_DIRECTION_LABELS;

/** Buchhaltung eingeschaltet: Auswahllisten und gewaehlte Richtung. `null` = Bestandsansicht. */
export interface BankAccountingUi {
  catalog: BankCatalogDto;
  direction: BankDirectionKey;
}

function hrefFor(tab: string, direction: BankDirectionKey, search: string, page?: number): string {
  const q = new URLSearchParams({ tab });
  if (direction !== "ALL") q.set("dir", direction);
  if (search) q.set("q", search);
  if (page !== undefined && page > 1) q.set("page", String(page));
  return `/bankabgleich?${q.toString()}`;
}

const pill = (active: boolean): string =>
  `rounded-md border px-3 py-1.5 ${active ? "border-pen bg-pen/10 font-medium text-ink" : "border-rule text-ink-soft hover:bg-paper"}`;

const EMPTY_TEXT: Record<BankTabKey, string> = {
  REVIEW: "Kein Vorschlag zu prüfen.",
  OPEN: "Alles zugeordnet, hier ist nichts mehr offen.",
  DONE: "Noch nichts erledigt.",
  ALL: "Keine Umsätze in dieser Ansicht.",
};

interface BulkResult {
  id: string;
  label: string;
  error: string | null;
}

/** Ergebnis der Sammeluebernahme, je Zeile: gebucht oder warum nicht. */
export function BankBulkResult({ results }: { results: readonly BulkResult[] }) {
  const booked = results.filter((r) => r.error === null).length;
  const failed = results.length - booked;
  return (
    <div role="status" className="space-y-2 rounded-md border border-rule bg-paper p-3 text-sm">
      <p className="font-medium text-ink">
        {booked} von {results.length} Zahlungen gebucht.{failed > 0 ? ` ${failed} nicht gebucht:` : ""}
      </p>
      <ul className="space-y-1">
        {[...results]
          .sort((a, b) => Number(a.error === null) - Number(b.error === null))
          .map((r) => (
            <li key={r.id} className={r.error === null ? "text-ink-soft" : "text-stamp"}>
              <span aria-hidden="true">{r.error === null ? "✓" : "✗"} </span>
              {r.label}: {r.error ?? "gebucht"}
            </li>
          ))}
      </ul>
    </div>
  );
}

interface Props {
  rows: BankRowView[];
  tab: BankTabKey;
  counts: Record<BankTabKey, number>;
  page: number;
  pageCount: number;
  accounting?: BankAccountingUi | null;
  /** Suchtext der Seite ("" = keine Suche), bleibt in den Reiter- und Seitenlinks. */
  q?: string;
  /** Nur die neuesten offenen Umsaetze wurden auf Vorschlaege geprueft. */
  reviewTruncated?: boolean;
}

/** Umsatzliste mit Reitern, Auswahl sicherer Vorschlaege und Einzelaktionen. */
export function BankTransactionTable({ rows, tab, counts, page, pageCount, accounting = null, q = "", reviewTruncated = false }: Props) {
  const direction: BankDirectionKey = accounting?.direction ?? "ALL";
  const mayEdit = useMayEdit();
  const router = useRouter();
  const bulkRef = useRef<ConfirmDialogHandle>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [bulk, setBulk] = useState<BulkResult[] | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  /** Abweichungen von der Vorauswahl je Vorschlag; ein neuer Vorschlag beginnt wieder mit der Vorauswahl. */
  const [choice, setChoice] = useState<ReadonlyMap<string, boolean>>(new Map());

  const exec: Exec = async (p, ok) => {
    const r = await p;
    if (!r.ok) return r.error;
    setBulk(null);
    setNotice(ok(r.data));
    router.refresh();
    return null;
  };

  // Der Bericht steht ueber der Liste; nach der Sammeluebernahme dorthin springen.
  useEffect(() => {
    if (bulk !== null) resultRef.current?.focus();
  }, [bulk]);

  const candidates = mayEdit ? rows.filter(selectable) : [];
  const keyOf = (r: BankRowView) => r.proposal!.fingerprint;
  const isChecked = (r: BankRowView) => choice.get(keyOf(r)) ?? preselected(r);
  const selected = candidates.filter(isChecked);
  const withoutReceipt = selected.filter((r) => r.proposal!.notes.includes("RECEIPT_MISSING")).length;
  const setAll = (checked: boolean) => setChoice(new Map(candidates.map((r) => [keyOf(r), checked])));

  async function runBulk() {
    const chosen = selected;
    setBulkBusy(true);
    setBulkError(null);
    try {
      const r = await acceptProposalsAction({ items: chosen.map((c) => ({ transactionId: c.id, fingerprint: c.proposal!.fingerprint })), onlySure: true });
      if (r.ok) {
        const byId = new Map(r.data.map((x) => [x.transactionId, x]));
        setNotice(null);
        setBulk(
          chosen.map((c) => {
            const x = byId.get(c.id);
            return {
              id: c.id,
              label: `${c.counterpartyName ?? "Unbekannt"}, ${formatCents(c.amountCents, c.currency)}, ${proposalText(c.proposal!, c.currency)}`,
              error: x === undefined ? "keine Rückmeldung" : x.ok ? null : (x.error ?? "nicht gebucht"),
            };
          }),
        );
      } else setBulkError(r.error);
    } catch {
      setBulkError("Keine Antwort vom Server. Ein Teil der Zahlungen kann gebucht sein. Bitte die Seite neu laden und nachsehen.");
    } finally {
      bulkRef.current?.close();
      setBulkBusy(false);
      router.refresh();
    }
  }

  return (
    <div className="space-y-4">
      <nav aria-label="Umsatzstatus" className="flex flex-wrap gap-2 text-sm">
        {(Object.keys(BANK_TAB_LABELS) as BankTabKey[]).map((t) => (
          <Link key={t} href={hrefFor(t, direction, q)} aria-current={t === tab ? "page" : undefined} className={pill(t === tab)}>
            {BANK_TAB_LABELS[t]} ({counts[t]})
          </Link>
        ))}
      </nav>
      {accounting && (
        <nav aria-label="Richtung" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          {(Object.keys(BANK_DIRECTION_LABELS) as BankDirectionKey[]).map((d) => (
            <Link
              key={d}
              href={hrefFor(tab, d, q)}
              aria-current={d === direction ? "page" : undefined}
              className={d === direction ? "py-1 font-medium text-ink underline decoration-pen decoration-2 underline-offset-4" : "py-1 text-ink-soft hover:text-ink"}
            >
              {BANK_DIRECTION_LABELS[d]}
            </Link>
          ))}
        </nav>
      )}

      {tab === "REVIEW" && reviewTruncated ? (
        <p role="note" className="text-sm text-ink-soft">
          Es sind sehr viele Umsätze offen. Vorschläge gibt es hier nur für die neuesten, ältere stehen unter „Offen“.
        </p>
      ) : null}

      <div ref={resultRef} tabIndex={-1} aria-live="polite" className="space-y-2 outline-none">
        {notice && <p className="rounded-md border border-rule bg-paper px-3 py-2 text-sm text-ink">{notice}</p>}
        {bulk && <BankBulkResult results={bulk} />}
        {bulkError && (
          <p role="alert" className="rounded-md border border-stamp/30 bg-stamp/10 px-3 py-2 text-sm text-stamp">
            {bulkError}
          </p>
        )}
      </div>

      <ConfirmDialog
        ref={bulkRef}
        title={selected.length === 1 ? "1 Zahlung buchen?" : `${selected.length} Zahlungen buchen?`}
        confirmLabel="Jetzt buchen"
        busy={bulkBusy}
        onConfirm={() => void runBulk()}
        message={
          <div className="space-y-2">
            <p>Jede Zahlung wird einzeln so gebucht, wie der Vorschlag es zeigt. Klappt eine nicht, werden die anderen trotzdem gebucht.</p>
            {withoutReceipt > 0 ? <p>Bei {withoutReceipt} fehlt noch ein Beleg. Er steht danach unter „Belege fehlen“.</p> : null}
          </div>
        }
      />

      {rows.length === 0 ? (
        <p className="rounded-md border border-rule bg-paper px-3 py-6 text-center text-sm text-ink-muted">{q ? "Keine Umsätze in dieser Ansicht." : EMPTY_TEXT[tab]}</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <BankTransactionRow
              key={r.id}
              row={r}
              exec={exec}
              catalog={accounting?.catalog ?? null}
              {...(mayEdit && selectable(r) ? { selection: { checked: isChecked(r), onChange: (c: boolean) => setChoice((cur) => new Map(cur).set(keyOf(r), c)) } } : {})}
            />
          ))}
        </ul>
      )}

      {candidates.length > 0 && (
        <div className="sticky bottom-[calc(var(--bottom-nav)+0.75rem)] z-10 flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-rule-strong bg-sheet p-3 text-sm shadow-sm">
          <Button variant="primary" disabled={selected.length === 0 || bulkBusy} onClick={() => bulkRef.current?.open()}>
            Ausgewählte übernehmen ({selected.length})
          </Button>
          <Button variant="quiet" size="sm" onClick={() => setAll(selected.length === 0)}>
            {selected.length === 0 ? "Alle auswählen" : "Abwählen"}
          </Button>
        </div>
      )}

      {pageCount > 1 && (
        <nav aria-label="Seiten" className="flex items-center justify-between text-sm">
          {page > 1 ? <Link href={hrefFor(tab, direction, q, page - 1)} className="underline">← Vorherige</Link> : <span />}
          <span className="text-ink-muted">
            Seite {page} von {pageCount}
          </span>
          {page < pageCount ? <Link href={hrefFor(tab, direction, q, page + 1)} className="underline">Nächste →</Link> : <span />}
        </nav>
      )}
    </div>
  );
}
