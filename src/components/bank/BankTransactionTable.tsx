"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { acceptProposalsAction, undoAcceptedAction } from "@/app/bankabgleich/accounting-actions";
import { Button, buttonClass } from "@/components/ui/Button";
import { chipClass } from "@/components/ui/chip";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { formatCents } from "@/lib/money";
import { AmountText } from "./AmountText";
import { BankToast, type BankToastState } from "./BankToast";
import { BankTransactionRow, type Exec } from "./BankTransactionRow";
import type { AcceptRowDto, BankCatalogDto } from "./bank-accounting-core";
import { counterpartyLabel, preselected, proposalText, selectable, type BankRowView } from "./bank-view";

export const BANK_TAB_LABELS = { REVIEW: "Vorschlag prüfen", OPEN: "Offen", DONE: "Erledigt", ALL: "Alle" } as const;
export type BankTabKey = keyof typeof BANK_TAB_LABELS;

export const BANK_DIRECTION_LABELS = { ALL: "Alle", CRDT: "Eingänge", DBIT: "Ausgänge" } as const;
export type BankDirectionKey = keyof typeof BANK_DIRECTION_LABELS;

/** Buchhaltung eingeschaltet: Auswahllisten und gewaehlte Richtung. `null` = Bestandsansicht. */
export interface BankAccountingUi {
  catalog: BankCatalogDto;
  direction: BankDirectionKey;
}

function hrefFor(tab: string, direction: BankDirectionKey, search: string, account: string | undefined, days: { from?: string; to?: string }, page?: number): string {
  const q = new URLSearchParams({ tab });
  if (account) q.set("konto", account);
  if (days.from) q.set("von", days.from);
  if (days.to) q.set("bis", days.to);
  if (direction !== "ALL") q.set("dir", direction);
  if (search) q.set("q", search);
  if (page !== undefined && page > 1) q.set("page", String(page));
  return `/bankabgleich?${q.toString()}`;
}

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
    <div role="status" className="space-y-2 card p-5 text-sm">
      <p className="font-medium text-ink">
        {booked} von {results.length} Zahlungen gebucht.{failed > 0 ? ` ${failed} nicht gebucht:` : ""}
      </p>
      <ul className="space-y-1">
        {[...results]
          .sort((a, b) => Number(a.error === null) - Number(b.error === null))
          .map((r) => (
            <li key={r.id} className={r.error === null ? "text-ink-soft" : "text-stamp"}>
              <span aria-hidden="true">{r.error === null ? "✓" : "✗"} </span>
              <AmountText text={r.label} />: {r.error ?? "gebucht"}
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
  /** Gewaehltes Konto der Kontenleiste (Schluessel), bleibt ebenso in den Links. */
  account?: string;
  /** Buchungstag von/bis, bleibt in den Links erhalten. */
  days?: { from?: string; to?: string };
  /** Suchfeld der Seite; steht mit der Richtung in einer Zeile. */
  search?: ReactNode;
  /** Nur die neuesten offenen Umsaetze wurden auf Vorschlaege geprueft. */
  reviewTruncated?: boolean;
}

const DONE_LINK = { label: "Ansehen", href: "/bankabgleich?tab=DONE" };
const NO_ANSWER = "Keine Antwort vom Server. Ein Teil der Zahlungen kann gebucht sein. Bitte die Seite neu laden und nachsehen.";

type UndoItem = { transactionId: string } & NonNullable<AcceptRowDto["undo"]>;
const undoItems = (rows: readonly AcceptRowDto[]): UndoItem[] => rows.flatMap((r) => (r.ok && r.undo ? [{ transactionId: r.transactionId, ...r.undo }] : []));

/** Umsatzliste mit Reitern, Sammeluebernahme der sicheren Vorschlaege und Einzelaktionen. */
export function BankTransactionTable({ rows, tab, counts, page, pageCount, accounting = null, q = "", account, days = {}, search, reviewTruncated = false }: Props) {
  const direction: BankDirectionKey = accounting?.direction ?? "ALL";
  const router = useRouter();
  const bulkRef = useRef<ConfirmDialogHandle>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const [toast, setToast] = useState<BankToastState | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [bulk, setBulk] = useState<BulkResult[] | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  /** Abweichungen von der Vorauswahl je Vorschlag; jedes Oeffnen beginnt wieder mit der Vorauswahl. */
  const [choice, setChoice] = useState<ReadonlyMap<string, boolean>>(new Map());

  const exec: Exec = async (p, ok, booked = false) => {
    const r = await p;
    if (!r.ok) return r.error;
    setBulk(null);
    setToast({ text: ok(r.data), ...(booked ? { link: DONE_LINK } : {}) });
    router.refresh();
    return null;
  };

  // Gescheitertes steht ueber der Liste; nach der Sammeluebernahme dorthin springen.
  useEffect(() => {
    if (bulk !== null) resultRef.current?.focus();
  }, [bulk]);

  async function undo(items: UndoItem[]) {
    setUndoBusy(true);
    try {
      const r = await undoAcceptedAction({ items });
      const failed = r.ok ? r.data.filter((x) => !x.ok) : [];
      if (!r.ok) setToast({ text: `Nicht zurückgenommen. ${r.error}`, link: DONE_LINK });
      else if (failed.length > 0) setToast({ text: `${failed.length === 1 && items.length === 1 ? "Nicht zurückgenommen." : `${failed.length} von ${items.length} nicht zurückgenommen.`} ${failed[0]!.error ?? ""}`.trim(), link: DONE_LINK });
      else setToast({ text: items.length === 1 ? "Zurückgenommen. Die Zahlung ist wieder offen." : `${items.length} Zahlungen zurückgenommen. Sie sind wieder offen.` });
    } catch {
      setToast({ text: "Keine Antwort vom Server. Bitte die Seite neu laden und unter „Erledigt“ nachsehen." });
    } finally {
      setUndoBusy(false);
      router.refresh();
    }
  }
  const booked = (text: string, accepted: readonly AcceptRowDto[]): void => {
    const items = undoItems(accepted);
    setToast(items.length > 0 ? { text, onUndo: () => void undo(items) } : { text, link: DONE_LINK });
  };

  async function accept(row: BankRowView): Promise<string | null> {
    const proposal = row.proposal!;
    const r = await acceptProposalsAction({ items: [{ transactionId: row.id, fingerprint: proposal.fingerprint }] });
    if (!r.ok) return r.error;
    if (!r.data[0]?.ok) return r.data[0]?.error ?? "Die Zahlung wurde nicht gebucht.";
    setBulk(null);
    booked(`Gebucht: ${counterpartyLabel(row)}, ${proposalText(proposal, row.currency)}.${proposal.notes.includes("RECEIPT_MISSING") ? " Der Beleg fehlt noch." : ""}`, r.data);
    router.refresh();
    return null;
  }

  const mayEdit = useMayEdit();
  const candidates = mayEdit ? rows.filter(selectable) : [];
  const sure = candidates.filter(preselected).length;
  const keyOf = (r: BankRowView) => r.proposal!.fingerprint;
  const isChecked = (r: BankRowView) => choice.get(keyOf(r)) ?? preselected(r);
  const selected = candidates.filter(isChecked);
  const withoutReceipt = selected.filter((r) => r.proposal!.notes.includes("RECEIPT_MISSING")).length;

  async function runBulk() {
    const chosen = selected;
    setBulkBusy(true);
    setBulkError(null);
    try {
      const r = await acceptProposalsAction({ items: chosen.map((c) => ({ transactionId: c.id, fingerprint: c.proposal!.fingerprint })), onlySure: true });
      if (r.ok) {
        const byId = new Map(r.data.map((x) => [x.transactionId, x]));
        const results = chosen.map((c) => {
          const x = byId.get(c.id);
          return {
            id: c.id,
            label: `${counterpartyLabel(c)}, ${formatCents(c.amountCents, c.currency)}, ${proposalText(c.proposal!, c.currency)}`,
            error: x === undefined ? "keine Rückmeldung" : x.ok ? null : (x.error ?? "nicht gebucht"),
          };
        });
        const done = results.filter((x) => x.error === null).length;
        // Gescheitertes bleibt ueber der Liste stehen, sonst genuegt die Meldung.
        setBulk(done < results.length ? results : null);
        if (done > 0) booked(done === 1 ? "1 Zahlung gebucht." : `${done} Zahlungen gebucht.`, r.data);
        else setToast(null);
      } else setBulkError(r.error);
    } catch {
      setBulkError(NO_ANSWER);
    } finally {
      bulkRef.current?.close();
      setBulkBusy(false);
      router.refresh();
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Umsatzstatus" className="flex flex-wrap gap-2">
          {(Object.keys(BANK_TAB_LABELS) as BankTabKey[]).map((t) => (
            <AllowedLink key={t} href={hrefFor(t, direction, q, account, days)} aria-current={t === tab ? "page" : undefined} className={chipClass(t === tab)}>
              {BANK_TAB_LABELS[t]} ({counts[t]})
            </AllowedLink>
          ))}
        </nav>
        {candidates.length > 0 ? (
          <Button
            variant={sure > 0 ? "primary" : "secondary"}
            className="max-sm:w-full"
            disabled={bulkBusy}
            onClick={() => {
              setChoice(new Map());
              bulkRef.current?.open();
            }}
          >
            {sure > 1 ? `Alle ${sure} sicheren annehmen` : sure === 1 ? "1 sichere Zahlung annehmen" : "Mehrere annehmen"}
          </Button>
        ) : null}
      </div>
      {search || accounting ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          {search}
          {accounting ? (
            <nav aria-label="Richtung" className="flex flex-wrap gap-2">
              {(Object.keys(BANK_DIRECTION_LABELS) as BankDirectionKey[]).map((d) => (
                <AllowedLink key={d} href={hrefFor(tab, d, q, account, days)} aria-current={d === direction ? "page" : undefined} className={chipClass(d === direction)}>
                  {BANK_DIRECTION_LABELS[d]}
                </AllowedLink>
              ))}
            </nav>
          ) : null}
        </div>
      ) : null}

      {tab === "REVIEW" && reviewTruncated ? (
        <p role="note" className="text-sm text-ink-soft">
          Es sind sehr viele Umsätze offen. Vorschläge gibt es hier nur für die neuesten, ältere stehen unter „Offen“.
        </p>
      ) : null}

      <div ref={resultRef} tabIndex={-1} className="space-y-2 outline-none empty:hidden">
        {bulk && <BankBulkResult results={bulk} />}
        {bulkError && (
          <p role="alert" className="rounded-md bg-stamp-tint/12 px-3 py-2 text-sm text-stamp">
            {bulkError}
          </p>
        )}
      </div>

      <ConfirmDialog
        ref={bulkRef}
        title={selected.length === 1 ? "1 Zahlung buchen?" : `${selected.length} Zahlungen buchen?`}
        confirmLabel="Jetzt buchen"
        size="md"
        busy={bulkBusy}
        confirmDisabled={selected.length === 0}
        onConfirm={() => void runBulk()}
        message={
          <div className="space-y-3">
            <p>Jede Zahlung wird einzeln so gebucht, wie der Vorschlag es zeigt. Klappt eine nicht, werden die anderen trotzdem gebucht.</p>
            <ul className="max-h-[45vh] divide-y divide-rule overflow-y-auto rounded-md border border-rule">
              {candidates.map((r) => (
                <li key={r.id}>
                  <label className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-well">
                    <input
                      type="checkbox"
                      checked={isChecked(r)}
                      onChange={(e) => {
                        const { checked } = e.target;
                        setChoice((cur) => new Map(cur).set(keyOf(r), checked));
                      }}
                      className="mt-0.5 size-4 shrink-0 accent-pen"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex justify-between gap-3 text-ink">
                        <span className="min-w-0 [overflow-wrap:anywhere]">{counterpartyLabel(r)}</span>
                        <span className="tabular shrink-0 tabular-nums">
                          {r.direction === "DBIT" ? "−" : "+"}
                          {formatCents(r.amountCents, r.currency)}
                        </span>
                      </span>
                      <span className="block text-xs [overflow-wrap:anywhere]">
                        <AmountText text={proposalText(r.proposal!, r.currency)} />
                        {r.proposal!.notes.includes("RECEIPT_MISSING") ? <span className="text-seal">, Beleg fehlt noch</span> : null}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {withoutReceipt > 0 ? <p>Bei {withoutReceipt} fehlt noch ein Beleg. Er steht danach unter „Belege fehlen“.</p> : null}
            {pageCount > 1 ? <p>Das sind die Vorschläge dieser Seite. Auf den nächsten Seiten können weitere stehen.</p> : null}
          </div>
        }
      />

      {rows.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-[var(--radius-card)] bg-well px-4 py-10 text-center text-sm text-ink-soft">
          <p>{q || direction !== "ALL" ? "Keine Umsätze in dieser Ansicht." : EMPTY_TEXT[tab]}</p>
          {tab === "REVIEW" && counts.OPEN > 0 ? (
            <AllowedLink hide href={hrefFor("OPEN", direction, q, account, days)} className={buttonClass("secondary", "sm")}>
              Offene Umsätze ansehen
            </AllowedLink>
          ) : null}
        </div>
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <BankTransactionRow key={r.id} row={r} exec={exec} onAccept={accept} catalog={accounting?.catalog ?? null} />
          ))}
        </ul>
      )}

      {pageCount > 1 && (
        <nav aria-label="Seiten" className="flex items-center justify-between text-sm">
          {page > 1 ? <AllowedLink href={hrefFor(tab, direction, q, account, days, page - 1)} className="underline">← Vorherige</AllowedLink> : <span />}
          <span className="text-ink-muted">
            Seite {page} von {pageCount}
          </span>
          {page < pageCount ? <AllowedLink href={hrefFor(tab, direction, q, account, days, page + 1)} className="underline">Nächste →</AllowedLink> : <span />}
        </nav>
      )}
      <BankToast toast={toast} busy={undoBusy} onClose={() => setToast(null)} />
    </div>
  );
}
