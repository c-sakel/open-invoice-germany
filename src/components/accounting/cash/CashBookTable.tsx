"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { reverseCashEntryAction } from "@/app/actions/accounting-cash";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import { dayLabel } from "../accounting-ui";

export interface CashRowDto {
  day: string;
  journalEntryId: string;
  journalNumber: string;
  /** Laufende Nummer im Kassenbuch; null bei Bewegungen ausserhalb des Kassenbuchs (z. B. Barzahlung einer Rechnung). */
  cashNumber: number | null;
  kind: string | null;
  origin: string;
  text: string;
  inCents: number;
  outCents: number;
  balanceCents: number;
  receipt: { id: string; number: string | null } | null;
  negativeDay: boolean;
  /** Id des Kassenbucheintrags (null ausserhalb des Kassenbuchs). */
  cashEntryId: string | null;
  /** Der Eintrag wurde schon storniert. */
  reversed: boolean;
  /** Aufteilung auf mehrere Kategorien; leer bei einem einfachen Eintrag. */
  parts?: readonly { category: string; amountCents: number }[];
}

interface Props {
  cashBookId: string;
  rows: readonly CashRowDto[];
  openingCents: number;
  closingCents: number;
  /** Buchhaltung eingerichtet und eingeschaltet; sonst sind Aktionen gesperrt (der Server prueft es erneut). */
  enabled: boolean;
}

const KIND_LABEL: Readonly<Record<string, string>> = {
  BANK: "Bank",
  REVERSAL: "Storno",
};

function canReverse(r: CashRowDto): boolean {
  return r.cashEntryId !== null && !r.reversed && (r.kind === "CATEGORY" || r.kind === "COUNT_DIFF");
}

/** Storno-Dialog zum angeklickten Eintrag; oeffnet sich beim Einhaengen und haengt nach dem Schliessen wieder aus. */
function ReverseDialog({ row, onClose }: { row: CashRowDto; onClose: () => void }) {
  const router = useRouter();
  const dialog = useRef<ConfirmDialogHandle>(null);
  useEffect(() => dialog.current?.open(), []);
  const [busy, start] = useTransition();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(() => newUuid());

  function confirm() {
    const cashEntryId = row.cashEntryId;
    if (!cashEntryId) return;
    setError(null);
    start(async () => {
      const r = await reverseCashEntryAction({ cashEntryId, reason, idempotencyKey: key });
      if (!r.ok) return setError(r.error);
      dialog.current?.close();
      router.refresh();
    });
  }

  return (
    <ConfirmDialog
      ref={dialog}
      size="md"
      title={`Eintrag ${row.cashNumber ?? ""} stornieren?`}
      message={
        <div className="space-y-2">
          <p>Der Eintrag bleibt stehen. Dazu kommt ein Gegeneintrag mit eigener Nummer, der ihn aufhebt.</p>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-ink-muted">Warum? (mindestens 10 Zeichen)</span>
            <textarea value={reason} rows={3} maxLength={500} placeholder="z. B. Falscher Betrag eingetragen" onChange={(e) => setReason(e.target.value)} className={inputCls} />
          </label>
          <ErrorBanner message={error ?? undefined} />
        </div>
      }
      confirmLabel="Stornieren"
      tone="danger"
      confirmDisabled={reason.trim().length < 10}
      busy={busy}
      onConfirm={confirm}
      onClose={onClose}
    />
  );
}

function Reverse({ row, enabled, onClick }: { row: CashRowDto; enabled: boolean; onClick: (row: CashRowDto) => void }) {
  if (!canReverse(row)) return null;
  return (
    <IfAllowed>
      <Button variant="quiet" size="sm" disabled={!enabled} aria-label={`Eintrag ${row.cashNumber ?? ""} stornieren`} onClick={() => onClick(row)}>
        Stornieren
      </Button>
    </IfAllowed>
  );
}

function Details({ row: r }: { row: CashRowDto }) {
  return (
    <>
      <span className="break-words">{r.text}</span>
      {r.kind !== null && KIND_LABEL[r.kind] && <span className="ml-1.5 rounded bg-well px-1.5 py-0.5 text-xs">{KIND_LABEL[r.kind]}</span>}
      {r.reversed && <span className="ml-1.5 rounded bg-well px-1.5 py-0.5 text-xs">storniert</span>}
      {r.negativeDay && <span className="ml-1.5 text-xs text-stamp">Tagesbestand negativ</span>}
      {r.cashNumber === null && <span className="mt-0.5 block text-xs text-ink-muted">Nicht im Kassenbuch eingetragen, zum Beispiel eine bar bezahlte Rechnung</span>}
      {r.parts && r.parts.length > 0 ? (
        <ul className="mt-0.5 text-xs text-ink-muted">
          {r.parts.map((p, i) => (
            <li key={i}>
              {p.category}: {formatCents(p.amountCents)}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function ReceiptLink({ row: r }: { row: CashRowDto }) {
  return r.receipt ? (
    <AllowedLink href={`/eingang/${r.receipt.id}`} className="font-medium text-pen hover:underline">
      {r.receipt.number ?? "Beleg"}
    </AllowedLink>
  ) : null;
}

function BalanceLine({ label, cents, strong = false }: { label: string; cents: number; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 px-4 py-3 text-sm ${strong ? "font-semibold" : "text-ink-soft"}`}>
      <span>{label}</span>
      <span className={`tabular-nums ${cents < 0 ? "text-stamp" : ""}`}>{formatCents(cents)}</span>
    </div>
  );
}

/** Monatsliste eines Kassenbuchs: am Computer als Tabelle, am Handy als Karten; Storno je Eintrag (Pflichtgrund). */
export function CashBookTable({ cashBookId, rows, openingCents, closingCents, enabled }: Props) {
  const [target, setTarget] = useState<CashRowDto | null>(null);
  const key = (r: CashRowDto) => `${r.journalEntryId}-${r.cashNumber ?? "x"}`;
  return (
    <div className="card overflow-hidden" data-cash-book={cashBookId}>
      <div className="divide-y divide-rule md:hidden">
        <BalanceLine label="Am Anfang des Monats" cents={openingCents} />
        {rows.length === 0 && <p className="px-4 py-6 text-center text-sm text-ink-muted">In diesem Monat gibt es keine Einträge.</p>}
        {rows.map((r) => (
          <div key={key(r)} className="space-y-1 px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 text-sm font-medium text-ink">
                <Details row={r} />
              </div>
              <span className={`shrink-0 font-semibold tabular-nums ${r.inCents > 0 ? "text-ledger" : "text-ink"}`}>{r.inCents > 0 ? `+${formatCents(r.inCents)}` : `−${formatCents(r.outCents)}`}</span>
            </div>
            <div className="flex min-h-9 flex-wrap items-center gap-x-3 text-xs text-ink-muted">
              <span>{`${r.cashNumber !== null ? `Nr. ${r.cashNumber}, ` : ""}${dayLabel(r.day)}`}</span>
              <span>{`Bestand ${formatCents(r.balanceCents)}`}</span>
              <ReceiptLink row={r} />
              <span className="ml-auto">
                <Reverse row={r} enabled={enabled} onClick={setTarget} />
              </span>
            </div>
          </div>
        ))}
        <BalanceLine label="Am Ende" cents={closingCents} strong />
      </div>
      <div tabIndex={0} role="region" aria-label="Kassenbuch" className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[44rem] text-left text-sm">
          <caption className="sr-only">Kassenbuch</caption>
          <thead className="border-b border-rule text-xs text-ink-muted">
            <tr>
              <th className="px-3 py-2 font-medium">Nr.</th>
              <th className="px-3 py-2 font-medium">Tag</th>
              <th className="px-3 py-2 font-medium">Wofür</th>
              <th className="px-3 py-2 text-right font-medium">Einnahme</th>
              <th className="px-3 py-2 text-right font-medium">Ausgabe</th>
              <th className="px-3 py-2 text-right font-medium">Bestand</th>
              <th className="px-3 py-2 font-medium">Beleg</th>
              <th className="px-3 py-2">
                <span className="sr-only">Aktion</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule">
            <tr className="text-ink-soft">
              <td className="px-3 py-2" colSpan={5}>
                Am Anfang des Monats
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{formatCents(openingCents)}</td>
              <td colSpan={2} />
            </tr>
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-center text-ink-muted">
                  In diesem Monat gibt es keine Einträge.
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={key(r)} className="align-top">
                <td className="px-3 py-2.5 tabular-nums">{r.cashNumber ?? ""}</td>
                <td className="whitespace-nowrap px-3 py-2.5">{dayLabel(r.day)}</td>
                <td className="px-3 py-2.5">
                  <Details row={r} />
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-ledger">{r.inCents > 0 ? formatCents(r.inCents) : ""}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{r.outCents > 0 ? formatCents(r.outCents) : ""}</td>
                <td className={`whitespace-nowrap px-3 py-2.5 text-right tabular-nums ${r.balanceCents < 0 ? "text-stamp" : ""}`}>{formatCents(r.balanceCents)}</td>
                <td className="px-3 py-2.5">
                  <ReceiptLink row={r} />
                </td>
                <td className="px-3 py-1.5 text-right">
                  <Reverse row={r} enabled={enabled} onClick={setTarget} />
                </td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td className="px-3 py-2.5" colSpan={5}>
                Am Ende
              </td>
              <td className={`px-3 py-2.5 text-right tabular-nums ${closingCents < 0 ? "text-stamp" : ""}`}>{formatCents(closingCents)}</td>
              <td colSpan={2} />
            </tr>
          </tbody>
        </table>
      </div>
      {target ? <ReverseDialog key={target.journalEntryId} row={target} onClose={() => setTarget(null)} /> : null}
    </div>
  );
}
