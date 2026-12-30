"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { previewDatevBatchAction, runDatevBatchAction } from "@/app/actions/accounting-datev";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import type { JournalBatchPlan } from "@/domain/accounting/datev/batch";
import type { HistoryRowDto } from "@/domain/export/datev/ui";
import { ACCOUNTING_DISCLAIMER, monthName } from "../accounting-ui";

export function BatchPreview({ plan }: { plan: JournalBatchPlan }) {
  const errors = plan.checks.filter((c) => c.level === "ERROR");
  const hints = plan.checks.filter((c) => c.level === "HINT");
  return (
    <div className="space-y-3 text-sm" data-testid="datev-batch-preview">
      <p>
        {plan.entryCount === 0
          ? "Keine Buchungen, die noch zu übergeben sind."
          : `${plan.entryCount} Buchungen${plan.lineCount > 0 ? `, ${plan.lineCount} Zeilen im Stapel` : ""}${plan.supplementCount > 0 ? `, davon ${plan.supplementCount} als Nachtrag` : ""}.`}
        {plan.supplementMonths.length > 0 && ` Nachträge aus: ${plan.supplementMonths.map(monthName).join(", ")}.`}
        {plan.newDebtors + plan.newCreditors > 0 && ` Neue Personenkonten: ${plan.newDebtors} Debitoren, ${plan.newCreditors} Kreditoren.`}
      </p>
      {errors.length > 0 && (
        <div className="rounded-md border border-stamp/30 bg-stamp/10 p-3 text-stamp">
          <p className="font-medium">Übergabe noch nicht möglich:</p>
          <ul className="mt-1 list-disc pl-5">
            {errors.map((c) => (
              <li key={`${c.code}|${c.message}`}>{c.message}</li>
            ))}
          </ul>
        </div>
      )}
      {hints.length > 0 && (
        <div className="rounded-md border border-pen/30 bg-pen/10 p-3">
          <p className="font-medium">Hinweise</p>
          <ul className="mt-1 list-disc pl-5">
            {hints.map((c) => (
              <li key={`${c.code}|${c.message}`}>{c.message}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Monat wählen, Vorschau mit Prüfungen, Übergabe mit Bestätigung. */
export function BatchPanel({ defaultMonth }: { defaultMonth: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [month, setMonth] = useState(defaultMonth);
  const [receiptLinks, setReceiptLinks] = useState(true);
  const [includeHandedOver, setIncludeHandedOver] = useState(false);
  const [plan, setPlan] = useState<JournalBatchPlan | null>(null);
  const [created, setCreated] = useState<HistoryRowDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const confirm = useRef<ConfirmDialogHandle>(null);
  const request = { month, receiptLinks, includeHandedOver };
  const manually = includeHandedOver || (plan?.checks.some((c) => c.code === "HANDED_OVER_MANUALLY") ?? false);
  const ready = plan !== null && plan.entryCount > 0 && plan.checks.every((c) => c.level !== "ERROR");

  function reset() {
    setPlan(null);
    setCreated(null);
    setError(null);
  }

  function preview() {
    reset();
    start(async () => {
      const r = await previewDatevBatchAction(request).catch(() => null);
      if (r === null) setError("Die Anfrage ist fehlgeschlagen. Bitte erneut versuchen.");
      else if (r.ok) setPlan(r.data);
      else setError(r.error);
    });
  }

  function handOver() {
    setError(null);
    start(async () => {
      const r = await runDatevBatchAction(request).catch(() => null);
      confirm.current?.close();
      if (r === null) setError("Die Antwort ist ausgeblieben. Bitte die Seite neu laden: Steht der Monat dort als übergeben, liegt der Stapel im Protokoll.");
      else if (!r.ok) setError(r.error);
      else {
        setCreated(r.data);
        setPlan(null);
      }
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink-soft">Monat</span>
          <input type="month" className={inputCls} value={month} onChange={(e) => { setMonth(e.target.value); setIncludeHandedOver(false); reset(); }} />
        </label>
        <label className="flex items-start gap-2 pb-2 text-sm">
          <input type="checkbox" className="mt-1" checked={receiptLinks} onChange={(e) => { setReceiptLinks(e.target.checked); reset(); }} />
          <span>Beleglinks setzen (Belegpaket vor dem Stapel einlesen)</span>
        </label>
      </div>
      <p className="text-xs text-ink-muted">Nur geschlossene Monate. Nachbuchungen in früher übergebene Monate kommen als eigener Nachtrag mit. Jede Buchung wird nur einmal übergeben.</p>
      <ErrorBanner message={error ?? undefined} />
      {plan && <BatchPreview plan={plan} />}
      {manually && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={includeHandedOver} onChange={(e) => { setIncludeHandedOver(e.target.checked); reset(); }} />
          <span>Der Monat wurde von Hand als übergeben markiert. Ich bestätige, dass die Kanzlei seine Buchungen noch nicht erhalten hat.</span>
        </label>
      )}
      {created && (
        <p role="status" className="text-sm text-ledger">
          Übergeben: {created.lineCount} Zeilen.{" "}
          <a className="font-medium underline" href={`/api/datev/${created.id}/file`}>Stapel herunterladen</a>{" "}
          <a className="font-medium underline" href={`/api/datev/${created.id}/receipts`}>Belegpaket herunterladen</a>
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" disabled={busy || month === ""} onClick={preview}>Vorschau</Button>
        <Button variant="primary" disabled={busy || !ready} onClick={() => confirm.current?.open()}>An Kanzlei übergeben</Button>
      </div>
      <ConfirmDialog
        ref={confirm}
        title={`${monthName(month)} an die Kanzlei übergeben?`}
        message={
          <div className="space-y-2">
            <p>Der Stapel lässt sich danach beliebig oft herunterladen, aber nicht neu erstellen. Spätere Änderungen sind nur als Nachtrag möglich.</p>
            <p>{ACCOUNTING_DISCLAIMER}</p>
          </div>
        }
        confirmLabel="Übergeben"
        busy={busy}
        onConfirm={handOver}
      />
    </div>
  );
}
