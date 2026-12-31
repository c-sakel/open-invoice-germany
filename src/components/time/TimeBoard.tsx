"use client";

/** Zeiten: Uhr oder Handeingabe, darunter je Kunde die offenen Zeiten mit einem Knopf zur Rechnung, dann das Erledigte. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { billTimesAction, deleteTimeAction, discardTimeDraftAction, discardTimerAction, releaseTimesAction } from "@/app/actions/time";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";
import { durationLabel } from "@/domain/time/calc";
import type { TimeRow } from "@/domain/time/entries";
import { germanDay } from "@/domain/travel/calc";
import { fromCents } from "@/lib/editor/parse";
import { formatCents } from "@/lib/money";
import { TimeForm, type TimeDraft } from "./TimeForm";
import { TimerCard, type TimerView } from "./TimerCard";

const sum = (rows: readonly TimeRow[], pick: (r: TimeRow) => number): number => rows.reduce((s, r) => s + pick(r), 0);
const groupBy = (rows: readonly TimeRow[], key: (r: TimeRow) => string): TimeRow[][] => {
  const map = new Map<string, TimeRow[]>();
  for (const r of rows) map.set(key(r), [...(map.get(key(r)) ?? []), r]);
  return [...map.values()];
};

export function TimeBoard({ timer, open, done, rates, today, limitReached }: { timer: TimerView | null; open: TimeRow[]; done: TimeRow[]; rates: Record<string, number>; today: string; limitReached: boolean }) {
  const router = useRouter();
  const { run, pending, note, setNote } = useAction();
  const [draft, setDraft] = useState<{ key: number; value: TimeDraft } | null>(null);
  const [confirm, setConfirm] = useState<{ text: string; label: string; call: () => void } | null>(null);
  const dialog = useRef<ConfirmDialogHandle>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const rateFor = (customerId: string | null): string => {
    const cents = (customerId === null ? undefined : rates[customerId]) ?? rates[""];
    return cents === undefined ? "" : fromCents(cents);
  };
  function edit(value: TimeDraft) {
    setNote(null);
    setDraft((d) => ({ key: (d?.key ?? 0) + 1, value }));
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }
  const editRow = (r: TimeRow) =>
    edit({ id: r.id, customerId: r.customerId, day: r.day, hours: String(Math.floor(r.minutes / 60)), minutes: String(r.minutes % 60), activity: r.activity, rate: r.rateCents > 0 ? fromCents(r.rateCents) : "", billable: r.billable });
  function ask(text: string, label: string, call: () => void) {
    setConfirm({ text, label, call });
    dialog.current?.open();
  }
  const bill = (customerId: string) =>
    run(
      () => billTimesAction(customerId),
      (res) => {
        if (res.ok && "invoiceId" in res && res.invoiceId) router.push(`/rechnungen/${res.invoiceId}/bearbeiten`);
      },
    );

  const line = (r: TimeRow, editable: boolean) => (
    <li key={r.id} className="py-3 first:pt-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words text-ink">{r.activity}</p>
          <p className="text-xs text-ink-muted">
            {germanDay(r.day)} · {durationLabel(r.minutes)}
            {r.billable ? ` × ${formatCents(r.rateCents)}` : ` · ${r.customerName}`}
          </p>
        </div>
        {r.billable && <span className="shrink-0 font-semibold text-ink tabular-nums">{formatCents(r.amountCents)}</span>}
      </div>
      {editable && (
        <div className="mt-1 -ml-2.5 flex gap-1">
          <Button variant="quiet" size="sm" className="min-h-9" onClick={() => editRow(r)}>
            Ändern
          </Button>
          <Button variant="danger-quiet" size="sm" className="min-h-9" onClick={() => ask(`„${r.activity}“ vom ${germanDay(r.day)} löschen?`, "Löschen", () => run(() => deleteTimeAction(r.id)))}>
            Löschen
          </Button>
        </div>
      )}
    </li>
  );

  const free = done.filter((r) => r.state === "NOT_BILLABLE");
  const invoices = groupBy(done.filter((r) => r.invoiceId !== null), (r) => r.invoiceId!);

  return (
    <div className="space-y-5">
      <div ref={formRef} className="scroll-mt-20 space-y-3">
        {draft ? (
          <TimeForm key={draft.key} initial={draft.value} rateFor={rateFor} run={run} pending={pending} onClose={() => setDraft(null)} />
        ) : (
          <TimerCard timer={timer} rateFor={rateFor} run={run} pending={pending} onDiscard={() => ask("Die laufende Zeit verwerfen? Es wird nichts eingetragen.", "Verwerfen", () => run(() => discardTimerAction()))} onManual={() => edit({ customerId: null, day: today, hours: "", minutes: "", activity: "", rate: rateFor(null), billable: true })} />
        )}
        <ActionNote note={note} />
      </div>

      {open.length === 0 && <p className="rounded-[var(--radius-card)] bg-well px-4 py-8 text-center text-sm text-ink-soft">Keine offenen Zeiten.</p>}
      {groupBy(open, (r) => r.customerId).map((rows) => (
        <Card key={rows[0]!.customerId} title={rows[0]!.customerName} action={<span className="shrink-0 text-sm text-ink-muted tabular-nums">{durationLabel(sum(rows, (r) => r.minutes))}</span>}>
          <ul className="divide-y divide-rule text-sm">{rows.map((r) => line(r, true))}</ul>
          <Button variant="primary" disabled={pending} className="mt-3 min-h-12 w-full text-base sm:w-auto sm:px-8" onClick={() => bill(rows[0]!.customerId)}>
            Offene Zeiten abrechnen: {formatCents(sum(rows, (r) => r.amountCents))}
          </Button>
        </Card>
      ))}

      {free.length > 0 && (
        <Card title="Wird nicht berechnet">
          <ul className="divide-y divide-rule text-sm">{free.map((r) => line(r, true))}</ul>
        </Card>
      )}

      {invoices.length > 0 && (
        <Card title="Auf Rechnungen">
          <ul className="divide-y divide-rule text-sm">
            {invoices.map((rows) => {
              const first = rows[0]!;
              const id = first.invoiceId!;
              return (
                <li key={id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link href={`/rechnungen/${id}`} className="font-medium text-pen hover:underline">
                        {first.invoiceNumber ?? "Entwurf"}
                      </Link>
                      <p className="break-words text-ink-soft">
                        {first.customerName} · {durationLabel(sum(rows, (r) => r.minutes))}
                        {first.state === "CANCELLED" && <span className="font-medium text-stamp"> · storniert</span>}
                      </p>
                    </div>
                    <span className="shrink-0 text-ink tabular-nums">{formatCents(sum(rows, (r) => r.amountCents))}</span>
                  </div>
                  {first.state === "DRAFT" && (
                    <Button
                      variant="danger-quiet"
                      size="sm"
                      className="mt-1 -ml-2.5 min-h-9"
                      onClick={() => ask("Den ganzen Entwurf löschen, auch Positionen, die du selbst ergänzt hast? Die Zeiten sind danach wieder offen.", "Entwurf verwerfen", () => run(() => discardTimeDraftAction(id)))}
                    >
                      Entwurf verwerfen
                    </Button>
                  )}
                  {first.state === "CANCELLED" && (
                    <Button variant="secondary" size="sm" className="mt-2 min-h-9" disabled={pending} onClick={() => run(() => releaseTimesAction(id))}>
                      Zeiten wieder freigeben
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {limitReached && <p className="mt-3 text-xs text-ink-muted">Hier stehen nur die neuesten Einträge.</p>}
        </Card>
      )}

      <ConfirmDialog ref={dialog} message={confirm?.text ?? ""} confirmLabel={confirm?.label ?? ""} tone="danger" onConfirm={() => confirm?.call()} />
    </div>
  );
}
