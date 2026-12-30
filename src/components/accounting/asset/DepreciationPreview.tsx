"use client";

import Link from "next/link";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { reverseDepreciationAction, runDepreciationAction } from "@/app/actions/accounting-asset";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import type { DepreciationPreview as PreviewDto } from "@/domain/accounting/asset/depreciation-run";
import { accountingErrorMessage, dayLabel } from "../accounting-ui";
import { isAccountingErrorCode } from "../bank-cash-ui";
import { BLOCKER_PRIOR_YEAR_TEXT, runConfirmText, GROUP_LABEL, METHOD_LABEL, NOT_REVERSIBLE_TEXT, SKIP_NEEDS_ACTION, SKIP_REASON_TEXT } from "./asset-ui";
import type { BookedDepreciationDto } from "./asset-core";

interface Props {
  preview: PreviewDto;
  initialKey: string;
  enabled: boolean;
  /** Gebuchte AfA des Jahres (Storno je Gut). */
  booked: readonly BookedDepreciationDto[];
  /** Fester Hinweis des Servers zum Dezember (Storno nur bei offenem Dezember). */
  reopenHint: string;
}

function blockerText(b: string): string {
  if (b === "PRIOR_YEAR_MISSING") return BLOCKER_PRIOR_YEAR_TEXT;
  return isAccountingErrorCode(b) ? accountingErrorMessage(b) : "Der Lauf ist derzeit nicht möglich.";
}

/** AfA-Vorschau eines Jahres: Guete mit Betrag und Konten, Auslassungsgruende hervorgehoben, Buchen nur mit dem Hash der Vorschau. */
export function DepreciationPreview({ preview, initialKey, enabled, booked, reopenHint }: Props) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [key, setKey] = useState(initialKey);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const hard = preview.blockers.filter((b) => b !== "PRIOR_YEAR_MISSING");
  const canRun = enabled && preview.count > 0 && hard.length === 0;

  const dialog = useRef<ConfirmDialogHandle>(null);

  // Neue Vorschau (anderer Hash) = neuer Auftrag: neue Idempotenz-Id.
  const [keyHash, setKeyHash] = useState(preview.previewHash);
  if (keyHash !== preview.previewHash) {
    setKeyHash(preview.previewHash);
    setKey(newUuid());
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (canRun) dialog.current?.open();
  }

  function confirm() {
    setError(null);
    setDone(null);
    start(async () => {
      let r;
      try {
        r = await runDepreciationAction({ year: preview.year, previewHash: preview.previewHash, idempotencyKey: key });
      } catch {
        setKey(newUuid());
        dialog.current?.close();
        return setError("Die Anfrage ist fehlgeschlagen. Bitte die Seite neu laden und die Vorschau prüfen.");
      }
      dialog.current?.close();
      if (!r.ok) {
        // Nach einem Fehler gilt der Auftrag als erledigt: ein neuer Versuch braucht eine neue Id.
        setKey(newUuid());
        return setError(r.error);
      }
      setDone(r.data.replayed ? `Der Lauf war schon gebucht: ${r.data.count} Anlagegüter, ${formatCents(r.data.totalCents)}.` : `AfA ${r.data.year} gebucht: ${r.data.count} Anlagegüter, ${formatCents(r.data.totalCents)}.`);
      setKey(newUuid());
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-soft">
        {`Buchungstag ${dayLabel(preview.bookingDate)}. Zu buchen: ${preview.count} Anlagegüter, zusammen ${formatCents(preview.totalCents)}.`}
      </p>
      {preview.blockers.length > 0 && (
        <ul className="space-y-1 rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm text-stamp" aria-label="Hinweise zum Lauf">
          {preview.blockers.map((b) => (
            <li key={b}>{blockerText(b)}</li>
          ))}
        </ul>
      )}
      {preview.candidates.length > 0 && (
        <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          {`Es gibt ${preview.candidates.length} Buchungszeile(n) auf Anlagekonten ohne Anlagegut. `}
          <Link href="/buchhaltung/anlagen" className="font-medium text-pen hover:underline">
            Zu den Anlagen
          </Link>
        </p>
      )}
      {preview.credits.length > 0 && (
        <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          {`Es gibt ${preview.credits.length} Gutschrift(en) auf Anlagekonten, zusammen ${formatCents(preview.credits.reduce((s, c) => s + c.amountCents, 0))}. Sie mindern die Anschaffungskosten eines Anlageguts nicht von selbst: Anlagegut stornieren und von Hand mit dem geminderten Betrag neu anlegen.`}
        </p>
      )}
      <div className="overflow-x-auto rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)]">
        <table className="w-full min-w-[48rem] text-left text-sm">
          <caption className="sr-only">{`AfA-Vorschau ${preview.year}`}</caption>
          <thead className="border-b border-rule text-xs text-ink-muted">
            <tr>
              <th className="px-4 py-2 font-medium">Nr.</th>
              <th className="px-4 py-2 font-medium">Bezeichnung</th>
              <th className="px-4 py-2 font-medium">Gruppe und Methode</th>
              <th className="px-4 py-2 text-right font-medium">AfA</th>
              <th className="px-4 py-2 font-medium">Soll an Haben</th>
              <th className="px-4 py-2 font-medium">Hinweis</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule">
            {preview.items.map((i) => {
              const skipped = i.reason !== null;
              const action = i.reason !== null && SKIP_NEEDS_ACTION.has(i.reason);
              return (
                <tr key={i.assetId} data-skipped={skipped ? "true" : "false"} className={action ? "bg-stamp/10" : skipped ? "bg-well text-ink-muted" : undefined}>
                  <td className="px-4 py-2 tabular-nums">{i.number}</td>
                  <td className="px-4 py-2">
                    <Link href={`/buchhaltung/anlagen/${encodeURIComponent(i.assetId)}`} className="font-medium text-pen hover:underline">
                      {i.name}
                    </Link>
                  </td>
                  <td className="px-4 py-2">{`${GROUP_LABEL[i.group]}, ${METHOD_LABEL[i.method]}`}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{formatCents(i.amountCents)}</td>
                  <td className="px-4 py-2 tabular-nums">{i.debitAccount !== null && i.creditAccount !== null ? `${i.debitAccount} an ${i.creditAccount}` : "–"}</td>
                  <td className={`px-4 py-2 ${action ? "font-medium text-stamp" : ""}`}>{i.reason === null ? "" : SKIP_REASON_TEXT[i.reason]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <form onSubmit={submit} className="space-y-2" aria-label="AfA-Lauf">
        <input type="hidden" name="idempotencyKey" value={key} />
        <input type="hidden" name="previewHash" value={preview.previewHash} />
        <input type="hidden" name="year" value={preview.year} />
        <ErrorBanner message={error ?? undefined} />
        {done && (
          <p role="status" className="text-sm text-seal">
            {done}
          </p>
        )}
        <Button type="submit" variant="primary" disabled={busy || !canRun}>
          {busy ? "Bucht…" : "AfA buchen"}
        </Button>
        <ConfirmDialog
          ref={dialog}
          title={`AfA ${preview.year} buchen?`}
          message={<p>{runConfirmText(preview.year, preview.count, preview.totalCents, preview.bookingDate)}</p>}
          confirmLabel="Buchen"
          busy={busy}
          onConfirm={confirm}
        />
        <p className="text-xs text-ink-muted">Der Lauf bucht genau die angezeigte Vorschau. Hat sie sich inzwischen geändert, wird nichts gebucht und die Seite muss neu geladen werden.</p>
      </form>

      <section className="space-y-2" aria-label="Gebuchte AfA">
        <h2 className="text-[15px] font-semibold">Gebuchte AfA</h2>
        <p className="text-xs text-ink-muted">{`Ein Storno ist nur möglich, solange der Dezember des Jahres offen ist (sonst: ${reopenHint}).`}</p>
        {booked.length === 0 ? (
          <p className="text-sm text-ink-muted">Für dieses Jahr ist noch keine AfA gebucht.</p>
        ) : (
          <ul className="divide-y divide-rule rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)]">
            {booked.map((b) => (
              <BookedRow key={b.eventId} item={b} year={preview.year} enabled={enabled} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function BookedRow({ item, year, enabled }: { item: BookedDepreciationDto; year: number; enabled: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [key, setKey] = useState(() => newUuid());
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    start(async () => {
      let r;
      try {
        r = await reverseDepreciationAction({ eventId: item.eventId, year, reason, idempotencyKey: key });
      } catch {
        return setError("Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.");
      }
      if (!r.ok) return setError(r.error);
      setDone(`Gegenbuchung am ${dayLabel(r.data.date)}${r.data.shifted ? " (erster offener Folgemonat)" : ""}.`);
      setKey(newUuid());
      router.refresh();
    });
  }

  return (
    <li className="space-y-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="tabular-nums">{item.number}</span>
        <span className="font-medium">{item.name}</span>
        <span className="tabular-nums">{formatCents(item.amountCents)}</span>
      </div>
      {item.reversible ? (
        <form onSubmit={submit} className="flex flex-wrap items-end gap-2" aria-label={`Storno AfA ${item.number}`}>
          <label className="flex min-w-[16rem] flex-1 flex-col gap-1">
            <span className="text-xs text-ink-muted">Begründung (10 bis 500 Zeichen)</span>
            <input value={reason} required minLength={10} maxLength={500} onChange={(e) => setReason(e.target.value)} className={inputCls} />
          </label>
          <Button type="submit" variant="danger-quiet" disabled={busy || !enabled || reason.trim().length < 10}>
            {busy ? "Storniert…" : "AfA stornieren"}
          </Button>
        </form>
      ) : (
        <p className="text-xs text-ink-muted">{NOT_REVERSIBLE_TEXT}</p>
      )}
      <ErrorBanner message={error ?? undefined} />
      {done && (
        <p role="status" className="text-sm text-seal">
          {done}
        </p>
      )}
    </li>
  );
}
