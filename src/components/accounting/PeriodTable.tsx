"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { closePeriodAction, handOverPeriodAction, reopenPeriodAction } from "@/app/actions/accounting";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { ACCOUNTING_DISCLAIMER, MONTH_LABEL, dayLabel, periodStatusLabel, type PeriodRowDto } from "./accounting-ui";

interface Props {
  year: number;
  rows: readonly PeriodRowDto[];
  /** Buchhaltung eingerichtet und eingeschaltet; sonst sind die Aktionen gesperrt. */
  enabled: boolean;
}

/** Monate eines Jahres mit Status und den Aktionen Schließen, Wieder öffnen und An Kanzlei übergeben (Reihenfolge, Pflichtgrund und Nachtrag prüft der Server). */
export function PeriodTable({ year, rows, enabled }: Props) {
  return (
    <div className="space-y-3">
      <p className="max-w-3xl text-sm text-ink-soft">{ACCOUNTING_DISCLAIMER}</p>
      <div className="overflow-x-auto card" tabIndex={0}>
        <table className="w-full min-w-[48rem] text-left text-sm">
          <caption className="sr-only">{`Buchungsperioden ${year}`}</caption>
          <thead className="border-b border-rule text-xs text-ink-muted">
            <tr>
              <th className="px-4 py-2 font-medium">Monat</th>
              <th className="px-4 py-2 font-medium">Status</th>
              <th className="px-4 py-2 font-medium">Aufgaben</th>
              <th className="px-4 py-2 font-medium">Belege</th>
              <th className="px-4 py-2 font-medium">Bank und Kasse</th>
              <th className="px-4 py-2 font-medium">Aktionen</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule">
            {rows.map((r) => (
              <PeriodRow key={`${r.year}-${r.month}`} row={r} enabled={enabled} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PeriodRow({ row, enabled }: { row: PeriodRowDto; enabled: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [reopening, setReopening] = useState(false);
  const [reason, setReason] = useState("");
  const [supplement, setSupplement] = useState(false);
  const handover = useRef<ConfirmDialogHandle>(null);
  const label = `${MONTH_LABEL[row.month - 1] ?? row.month} ${row.year}`;
  const open = row.openTasks + row.blockedTasks;
  const canHandOver = row.status === "CLOSED" && (!row.handedOver || row.supplementOpen);

  function run(fn: () => Promise<{ ok: true; info?: string } | { ok: false; error: string }>, done?: () => void) {
    setError(null);
    setInfo(null);
    start(async () => {
      const r = await fn();
      if (r.ok) {
        if (r.info) setInfo(r.info);
        done?.();
      } else setError(r.error);
      router.refresh();
    });
  }

  function close() {
    run(async () => {
      const r = await closePeriodAction({ year: row.year, month: row.month });
      if (!r.ok) return r;
      const hints = [
        r.data.unbookedDocuments > 0 ? `${r.data.unbookedDocuments} Beleg(e) sind noch nicht gebucht` : null,
        r.data.openBankTransactions > 0 ? `${r.data.openBankTransactions} Bankumsatz/-umsätze sind noch nicht zugeordnet` : null,
        r.data.ignoredBankTransactions > 0 ? `${r.data.ignoredBankTransactions} Bankumsatz/-umsätze sind ignoriert und nicht gebucht` : null,
        r.data.missingReceipts > 0 ? `${r.data.missingReceipts} Buchung(en) mit Belegpflicht haben noch keinen Beleg` : null,
        r.data.assetCandidates > 0 ? `${r.data.assetCandidates} Anlagenkauf/-käufe ohne Anlagegut` : null,
      ].filter((h): h is string => h !== null);
      return { ok: true, info: hints.length > 0 ? `Geschlossen. Hinweis zu diesem Monat: ${hints.join("; ")}.` : "Geschlossen." };
    });
  }

  function reopen() {
    run(
      async () => {
        const r = await reopenPeriodAction({ year: row.year, month: row.month, reason, supplement });
        return r.ok ? { ok: true, info: "Wieder geöffnet." } : r;
      },
      () => {
        setReopening(false);
        setReason("");
        setSupplement(false);
      },
    );
  }

  function hand() {
    run(
      async () => {
        const r = await handOverPeriodAction({ year: row.year, month: row.month });
        return r.ok ? { ok: true, info: "An die Kanzlei übergeben." } : r;
      },
      () => handover.current?.close(),
    );
  }

  return (
    <tr className="align-top">
      <td className="px-4 py-2.5 font-medium">{label}</td>
      <td className="px-4 py-2.5">
        <span className={row.status === "CLOSED" ? "rounded bg-well px-1.5 py-0.5 text-xs font-medium" : "text-ink-soft"}>{periodStatusLabel(row)}</span>
        {row.handedOverDay && <span className="mt-0.5 block text-xs text-ink-muted">{`Übergeben am ${dayLabel(row.handedOverDay)}`}</span>}
        {row.reopenReason && row.status === "OPEN" && <span className="mt-0.5 block text-xs text-ink-muted">{`Wieder geöffnet: ${row.reopenReason}`}</span>}
      </td>
      <td className="px-4 py-2.5">
        {open > 0 ? (
          <AllowedLink href="/buchhaltung/klaeren" className="font-medium text-stamp hover:underline">
            {`${row.openTasks} offen, ${row.blockedTasks} blockiert`}
          </AllowedLink>
        ) : (
          <span className="text-ink-muted">keine</span>
        )}
      </td>
      <td className="px-4 py-2.5">{row.unbookedDocuments > 0 ? <span className="text-stamp">{`${row.unbookedDocuments} ungebucht`}</span> : <span className="text-ink-muted">alle gebucht</span>}</td>
      <td className="space-y-0.5 px-4 py-2.5">
        {row.openBankTransactions === 0 && row.ignoredBankTransactions === 0 && row.missingReceipts === 0 && row.assetCandidates === 0 && <span className="text-ink-muted">keine Hinweise</span>}
        {row.openBankTransactions > 0 && (
          <AllowedLink href="/bankabgleich" className="block font-medium text-stamp hover:underline">
            {`${row.openBankTransactions} offene ${row.openBankTransactions === 1 ? "Bankumsatz" : "Bankumsätze"}`}
          </AllowedLink>
        )}
        {row.ignoredBankTransactions > 0 && (
          <AllowedLink href="/bankabgleich" className="block text-ink-muted hover:underline">
            {`${row.ignoredBankTransactions} ${row.ignoredBankTransactions === 1 ? "ignorierter Umsatz" : "ignorierte Umsätze"} (nicht gebucht)`}
          </AllowedLink>
        )}
        {row.missingReceipts > 0 && (
          <AllowedLink href="/buchhaltung/belege-fehlen" className="block font-medium text-stamp hover:underline">
            {`${row.missingReceipts} ${row.missingReceipts === 1 ? "Beleg fehlt" : "Belege fehlen"}`}
          </AllowedLink>
        )}
        {row.assetCandidates > 0 && (
          <AllowedLink href="/buchhaltung/anlagen" className="block font-medium text-stamp hover:underline" data-hint="asset-candidates">
            {`${row.assetCandidates} ${row.assetCandidates === 1 ? "Anlagenkauf ohne Anlagegut" : "Anlagenkäufe ohne Anlagegut"}`}
          </AllowedLink>
        )}
      </td>
      <td className="space-y-2 px-4 py-2.5">
        <div className="flex flex-wrap gap-2">
          {row.status === "OPEN" && (
            <Button variant="secondary" size="sm" disabled={busy || !enabled} onClick={close}>
              Schließen
            </Button>
          )}
          {row.status === "CLOSED" && (
            <Button variant="secondary" size="sm" disabled={busy || !enabled} onClick={() => setReopening((v) => !v)}>
              Wieder öffnen
            </Button>
          )}
          {canHandOver && (
            <Button variant="secondary" size="sm" disabled={busy || !enabled} onClick={() => handover.current?.open()}>
              An Kanzlei übergeben
            </Button>
          )}
        </div>
        {reopening && (
          <div className="space-y-2 rounded-md bg-well p-3">
            <label className="flex flex-col gap-1 text-xs text-ink-muted">
              Grund (10 bis 500 Zeichen)
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} className={inputCls} />
            </label>
            {row.handedOver && (
              <label className="flex items-start gap-2 text-xs text-ink-soft">
                <input type="checkbox" checked={supplement} onChange={(e) => setSupplement(e.target.checked)} className="mt-0.5" />
                <span>Der Monat wurde bereits an die Kanzlei übergeben. Ich bestätige, dass die Änderung als Nachtrag gilt und der Kanzlei erneut übergeben werden muss.</span>
              </label>
            )}
            <Button variant="primary" size="sm" disabled={busy || reason.trim().length < 10 || (row.handedOver && !supplement)} onClick={reopen}>
              Monat öffnen
            </Button>
          </div>
        )}
        <ErrorBanner message={error ?? undefined} />
        {info && (
          <p role="status" className="text-xs text-ink-soft">
            {info}
          </p>
        )}
        <ConfirmDialog
          ref={handover}
          title={`${label} an die Kanzlei übergeben?`}
          message={
            <div className="space-y-2">
              <p>Das setzt nur den Vermerk und erzeugt keine Datei; den Stapel erstellt die Seite „DATEV-Stapel“. Eine spätere Änderung ist nur noch als Nachtrag möglich.</p>
              <ErrorBanner message={error ?? undefined} />
            </div>
          }
          confirmLabel="Übergeben"
          busy={busy}
          onConfirm={hand}
        />
      </td>
    </tr>
  );
}
