"use client";

/** Offene Rechnungen auswaehlen und daraus die Ueberweisungsdatei erstellen. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { prepareTransferAction } from "@/app/actions/transfer";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { addIsoDays, formatIsoDayDe, isIsoDay } from "@/lib/iso-day";
import { formatCents } from "@/lib/money";
import type { Payable } from "@/domain/transfer/payables";
import { skontoFor } from "@/schemas/transfer";

interface Props {
  rows: Payable[];
  today: string;
  maxDay: string;
  /** Schon angehakt (Einstieg vom Beleg). */
  preselected: string | null;
  requestKey: string;
}

const NOTE = "rounded-md px-3 py-2";

export function TransferPicker({ rows, today, maxDay, preselected, requestKey }: Props) {
  const router = useRouter();
  const [day, setDay] = useState(today);
  const isFree = (r: Payable) => r.blocked === null && r.preparedOrderId === null;
  const usable = rows.filter(isFree);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(usable.filter((r) => r.id === preselected && r.ibanChanged === null).map((r) => r.id)));
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set());
  const [noSkonto, setNoSkonto] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  const dayOk = isIsoDay(day) && day >= today && day <= maxDay;

  const toggle = (set: ReadonlySet<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };
  const skontoOf = (r: Payable) => (dayOk && !noSkonto.has(r.id) ? skontoFor(r.skonto, day) : null);
  const amountOf = (r: Payable) => r.amountCents - (skontoOf(r)?.discountCents ?? 0);
  const chosen = usable.filter((r) => picked.has(r.id));
  const total = chosen.reduce((sum, r) => sum + amountOf(r), 0);
  const soon = usable.filter((r) => r.ibanChanged === null && r.dueDay !== null && r.dueDay <= addIsoDays(today, 7));

  function submit() {
    setError(undefined);
    start(async () => {
      try {
        const res = await prepareTransferAction({
          requestKey,
          executionDay: day,
          expectedTotalCents: total,
          items: chosen.map((r) => ({ incomingInvoiceId: r.id, skonto: skontoOf(r) !== null, ibanConfirmed: confirmed.has(r.id) })),
        });
        if (res.ok && res.id) router.push(`/buchhaltung/ueberweisungen/${res.id}`);
        else setError(res.error ?? "Die Datei konnte nicht erstellt werden.");
      } catch {
        setError("Keine Antwort vom Server. Bitte die Seite neu laden und nachsehen, ob die Datei schon erstellt wurde.");
      }
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink-soft">Überweisen am</span>
          <input type="date" className={inputCls} value={day} min={today} max={maxDay} onChange={(e) => setDay(e.target.value)} />
        </label>
        {soon.length > 0 ? (
          <Button variant="secondary" onClick={() => setPicked(new Set([...picked, ...soon.map((r) => r.id)]))}>
            Fällige auswählen ({soon.length})
          </Button>
        ) : null}
      </div>
      {dayOk ? null : <p role="alert" className="text-sm text-stamp">Bitte einen Tag zwischen heute und {formatIsoDayDe(maxDay)} wählen.</p>}

      <ul className="space-y-2" aria-label="Offene Rechnungen">
        {[...usable, ...rows.filter((r) => !isFree(r))].map((r) => {
          const free = isFree(r);
          const needsCheck = r.ibanChanged !== null && !confirmed.has(r.id);
          const step = dayOk ? skontoFor(r.skonto, day) : null;
          const overdue = r.dueDay !== null && r.dueDay < today;
          return (
            <li key={r.id} data-payable={r.id} className="flex flex-col gap-2 rounded-[var(--radius-card)] bg-sheet p-4 text-sm shadow-[var(--shadow-card)]">
              <label className={`flex items-start gap-3 ${free && !needsCheck ? "cursor-pointer" : ""}`}>
                <input
                  type="checkbox"
                  className="mt-0.5 size-5 shrink-0 accent-pen"
                  disabled={!free || needsCheck}
                  checked={free && picked.has(r.id)}
                  onChange={(e) => setPicked(toggle(picked, r.id, e.target.checked))}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-start justify-between gap-3">
                    <span className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{r.supplier}</span>
                    <span className="tabular shrink-0 font-semibold text-ink">{formatCents(free ? amountOf(r) : r.amountCents, r.currency)}</span>
                  </span>
                  <span className="block text-ink-muted [overflow-wrap:anywhere]">
                    {r.number ?? "ohne Nummer"}
                    {r.dueDay ? <> · <span className={overdue ? "font-medium text-stamp" : ""}>{overdue ? "überfällig seit" : "fällig"} {formatIsoDayDe(r.dueDay)}</span></> : null}
                  </span>
                  {free && r.iban ? <span className="block text-ink-muted [overflow-wrap:anywhere]">{r.recipient === r.supplier ? "" : `${r.recipient}, `}{r.iban}{r.ibanFirst ? " (noch kein früherer Beleg zum Vergleich)" : ""}</span> : null}
                </span>
              </label>
              <div className="space-y-2 pl-8 empty:hidden">
                {free && step ? (
                  <label className="flex items-start gap-2 text-ink-soft">
                    <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-pen" checked={!noSkonto.has(r.id)} onChange={(e) => setNoSkonto(toggle(noSkonto, r.id, !e.target.checked))} />
                    <span>
                      Skonto abziehen: {formatCents(step.discountCents)} (bis {formatIsoDayDe(step.until)})
                      {r.booked ? null : <span className="block text-xs text-ink-muted">Der Beleg ist noch nicht gebucht. Bitte vor dem Bankabgleich buchen, sonst passt die Zahlung nicht.</span>}
                    </span>
                  </label>
                ) : null}
                {free && r.ibanChanged ? (
                  <div role="alert" className={`${NOTE} space-y-2 bg-stamp/10 text-ink`}>
                    <p>
                      <span className="font-medium">Neue Bankverbindung.</span> {r.ibanChanged.previousIban ? `Früher: ${r.ibanChanged.previousIban}. ` : ""}Bitte beim Lieferanten nachfragen, unter einer Nummer, die du schon kennst.
                    </p>
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-4 shrink-0 accent-pen"
                        checked={confirmed.has(r.id)}
                        onChange={(e) => {
                          setConfirmed(toggle(confirmed, r.id, e.target.checked));
                          setPicked(toggle(picked, r.id, e.target.checked));
                        }}
                      />
                      <span>Der Lieferant hat die neue IBAN bestätigt.</span>
                    </label>
                  </div>
                ) : null}
                {r.preparedOrderId ? (
                  <p className="text-ink-soft">
                    Überweisung vorbereitet.{" "}
                    <Link href={`/buchhaltung/ueberweisungen/${r.preparedOrderId}`} className="font-medium text-pen hover:underline">
                      Datei ansehen
                    </Link>
                  </p>
                ) : r.blocked ? (
                  <p className="text-ink-soft">
                    {r.blocked}{" "}
                    <Link href={`/eingang/${r.id}`} className="font-medium text-pen hover:underline">
                      Beleg öffnen
                    </Link>
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="sticky bottom-[calc(var(--bottom-nav)+0.75rem)] z-10 space-y-2 rounded-[var(--radius-card)] border border-rule-strong bg-sheet p-3 shadow-sm">
        <ErrorBanner message={error} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink-soft" aria-live="polite">
            {chosen.length === 0 ? "Nichts ausgewählt" : <>{chosen.length} ausgewählt · <span className="tabular font-semibold text-ink">{formatCents(total)}</span></>}
          </p>
          <Button variant="primary" disabled={busy || chosen.length === 0 || !dayOk} onClick={submit}>
            {busy ? "Wird erstellt …" : "Datei erstellen"}
          </Button>
        </div>
      </div>
    </div>
  );
}
