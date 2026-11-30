"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { reverseCashEntryAction } from "@/app/actions/accounting-cash";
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
  COUNT_DIFF: "Kassendifferenz",
  REVERSAL: "Storno",
};

function canReverse(r: CashRowDto): boolean {
  return r.cashEntryId !== null && !r.reversed && (r.kind === "CATEGORY" || r.kind === "COUNT_DIFF");
}

function ReverseButton({ cashEntryId, label }: { cashEntryId: string; label: string }) {
  const router = useRouter();
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [busy, start] = useTransition();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState(() => newUuid());

  function confirm() {
    setError(null);
    start(async () => {
      const r = await reverseCashEntryAction({ cashEntryId, reason, idempotencyKey: key });
      if (!r.ok) return setError(r.error);
      dialog.current?.close();
      setReason("");
      setKey(newUuid());
      router.refresh();
    });
  }

  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => dialog.current?.open()}>
        Stornieren
      </Button>
      <ConfirmDialog
        ref={dialog}
        size="md"
        title={`Eintrag ${label} stornieren?`}
        message={
          <div className="space-y-2">
            <p>Der Eintrag bleibt bestehen; es wird ein Gegeneintrag mit neuer laufender Nummer erstellt. Der Kassenbestand darf dadurch nicht negativ werden.</p>
            <label className="flex flex-col gap-1 text-xs text-ink-muted">
              Grund (10 bis 500 Zeichen)
              <textarea value={reason} rows={3} maxLength={500} onChange={(e) => setReason(e.target.value)} className={inputCls} />
            </label>
            <ErrorBanner message={error ?? undefined} />
          </div>
        }
        confirmLabel="Stornieren"
        tone="danger"
        confirmDisabled={reason.trim().length < 10}
        busy={busy}
        onConfirm={confirm}
      />
    </>
  );
}

/** Monatsliste eines Kassenbuchs: Nr., Tag, Text, Einnahme, Ausgabe, Bestand, Beleg; Storno je Eintrag (Pflichtgrund). */
export function CashBookTable({ cashBookId, rows, openingCents, closingCents, enabled }: Props) {
  return (
    <div className="overflow-x-auto rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)]" data-cash-book={cashBookId}>
      <table className="w-full min-w-[48rem] text-left text-sm">
        <caption className="sr-only">Kassenbuch</caption>
        <thead className="border-b border-rule text-xs text-ink-muted">
          <tr>
            <th className="px-3 py-2 font-medium">Nr.</th>
            <th className="px-3 py-2 font-medium">Tag</th>
            <th className="px-3 py-2 font-medium">Text</th>
            <th className="px-3 py-2 text-right font-medium">Einnahme</th>
            <th className="px-3 py-2 text-right font-medium">Ausgabe</th>
            <th className="px-3 py-2 text-right font-medium">Bestand</th>
            <th className="px-3 py-2 font-medium">Beleg</th>
            <th className="px-3 py-2 font-medium">Aktion</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">
          <tr className="text-ink-soft">
            <td className="px-3 py-2" colSpan={5}>
              Anfangsbestand
            </td>
            <td className="px-3 py-2 text-right tabular-nums">{formatCents(openingCents)}</td>
            <td colSpan={2} />
          </tr>
          {rows.length === 0 && (
            <tr>
              <td colSpan={8} className="px-3 py-4 text-center text-ink-muted">
                In diesem Monat gibt es keine Kassenbewegungen.
              </td>
            </tr>
          )}
          {rows.map((r) => (
            <tr key={`${r.journalEntryId}-${r.cashNumber ?? "x"}`} className="align-top">
              <td className="px-3 py-2 tabular-nums">{r.cashNumber ?? <span className="text-ink-muted">–</span>}</td>
              <td className="px-3 py-2 whitespace-nowrap">{dayLabel(r.day)}</td>
              <td className="px-3 py-2">
                <span>{r.text}</span>
                {r.kind !== null && KIND_LABEL[r.kind] && <span className="ml-1.5 rounded bg-well px-1.5 py-0.5 text-xs">{KIND_LABEL[r.kind]}</span>}
                {r.cashNumber === null && <span className="ml-1.5 text-xs text-ink-muted">(nicht über das Kassenbuch erfasst)</span>}
                {r.reversed && <span className="ml-1.5 rounded bg-well px-1.5 py-0.5 text-xs">storniert</span>}
                {r.negativeDay && <span className="ml-1.5 text-xs text-stamp">Tagesbestand negativ</span>}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{r.inCents > 0 ? formatCents(r.inCents) : ""}</td>
              <td className="px-3 py-2 text-right tabular-nums">{r.outCents > 0 ? formatCents(r.outCents) : ""}</td>
              <td className={`px-3 py-2 text-right tabular-nums ${r.balanceCents < 0 ? "text-stamp" : ""}`}>{formatCents(r.balanceCents)}</td>
              <td className="px-3 py-2">
                {r.receipt ? (
                  <Link href={`/eingang/${r.receipt.id}`} className="font-medium text-pen hover:underline">
                    {r.receipt.number ?? "Beleg"}
                  </Link>
                ) : (
                  <span className="text-ink-muted">–</span>
                )}
              </td>
              <td className="px-3 py-2">
                {canReverse(r) && r.cashEntryId !== null &&
                  (enabled ? (
                    <ReverseButton cashEntryId={r.cashEntryId} label={String(r.cashNumber ?? "")} />
                  ) : (
                    <Button variant="secondary" size="sm" disabled>
                      Stornieren
                    </Button>
                  ))}
              </td>
            </tr>
          ))}
          <tr className="font-medium">
            <td className="px-3 py-2" colSpan={5}>
              Endbestand
            </td>
            <td className={`px-3 py-2 text-right tabular-nums ${closingCents < 0 ? "text-stamp" : ""}`}>{formatCents(closingCents)}</td>
            <td colSpan={2} />
          </tr>
        </tbody>
      </table>
    </div>
  );
}
