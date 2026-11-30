"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { cancelAssetAction, disposeAssetAction } from "@/app/actions/accounting-asset";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import { DISPOSAL_KINDS, type DisposalKind } from "@/schemas/accounting-report";
import { DISPOSAL_KIND_LABEL } from "./asset-ui";

interface Props {
  assetId: string;
  /** Berliner Tag `JJJJ-MM-TT` (Vorgabe und Obergrenze). */
  today: string;
  initialKey: string;
  enabled: boolean;
}

/** Abgang eines Anlageguts (Verkauf oder Verschrottung) mit Pflichtbegruendung; den Erloes bucht der Bediener selbst. */
export function AssetDisposeDialog({ assetId, today, initialKey, enabled }: Props) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [key, setKey] = useState(initialKey);
  const [date, setDate] = useState(today);
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [kind, setKind] = useState<DisposalKind>("SALE");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  function ask(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    dialog.current?.open();
  }

  function submit() {
    start(async () => {
      let r;
      try {
        r = await disposeAssetAction({ assetId, date, kind, reason, idempotencyKey: key });
      } catch {
        dialog.current?.close();
        return setError("Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.");
      }
      dialog.current?.close();
      if (!r.ok) return setError(r.error);
      setDone(`${r.data.replayed ? "Der Abgang war schon gebucht. " : "Abgang gebucht. "}AfA bis zum Abgang: ${formatCents(r.data.depreciationCents)}, Restbuchwert: ${formatCents(r.data.bookValueCents)}.`);
      setKey(newUuid());
      router.refresh();
    });
  }

  return (
    <details className="rounded-[var(--radius-card)] bg-sheet p-4 shadow-[var(--shadow-card)]">
      <summary className="cursor-pointer text-sm font-semibold">Abgang erfassen</summary>
      <form onSubmit={ask} className="mt-3 space-y-3" aria-label="Abgang">
        <input type="hidden" name="idempotencyKey" value={key} />
        <p className="text-xs text-ink-muted">Den Verkaufserlös buchen Sie selbst mit der Kategorie „Anlagenverkauf“. Die AfA bis einschließlich Abgangsmonat und den Restbuchwert bucht der Abgang.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Tag des Abgangs</span>
            <input type="date" value={date} max={today} required onChange={(e) => setDate(e.target.value)} className={inputCls} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Art</span>
            <select value={kind} onChange={(e) => setKind(DISPOSAL_KINDS.find((k) => k === e.target.value) ?? "SALE")} className={inputCls}>
              {DISPOSAL_KINDS.map((k) => (
                <option key={k} value={k}>
                  {DISPOSAL_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm sm:col-span-2">
            <span className="text-xs text-ink-muted">Begründung (10 bis 500 Zeichen)</span>
            <textarea value={reason} required minLength={10} maxLength={500} rows={2} onChange={(e) => setReason(e.target.value)} className={inputCls} />
          </label>
        </div>
        <ErrorBanner message={error ?? undefined} />
        {done && (
          <p role="status" className="text-sm text-seal">
            {done}
          </p>
        )}
        <Button type="submit" variant="primary" disabled={busy || !enabled || reason.trim().length < 10}>
          {busy ? "Bucht…" : "Abgang buchen"}
        </Button>
        <ConfirmDialog
          ref={dialog}
          tone="danger"
          title="Abgang buchen?"
          message={`${DISPOSAL_KIND_LABEL[kind]} am ${date.split("-").reverse().join(".")}: Die AfA bis zum Abgang und der Restbuchwert werden gebucht. Der Abgang kann nicht zurückgenommen werden.`}
          confirmLabel="Abgang buchen"
          busy={busy}
          onConfirm={submit}
        />
      </form>
    </details>
  );
}

/** Storno eines Anlageguts (nur ohne gebuchte AfA und ohne Abgang); Korrektur = Storno und neu anlegen. */
export function AssetCancelButton({ assetId, initialKey, enabled }: { assetId: string; initialKey: string; enabled: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [key, setKey] = useState(initialKey);
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  function ask(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    dialog.current?.open();
  }

  function submit() {
    start(async () => {
      let r;
      try {
        r = await cancelAssetAction({ assetId, reason, idempotencyKey: key });
      } catch {
        dialog.current?.close();
        return setError("Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.");
      }
      dialog.current?.close();
      if (!r.ok) return setError(r.error);
      setDone("Das Anlagegut ist storniert.");
      setKey(newUuid());
      router.refresh();
    });
  }

  return (
    <details className="rounded-[var(--radius-card)] bg-sheet p-4 shadow-[var(--shadow-card)]">
      <summary className="cursor-pointer text-sm font-semibold">Anlagegut stornieren</summary>
      <form onSubmit={ask} className="mt-3 space-y-3" aria-label="Storno">
        <input type="hidden" name="idempotencyKey" value={key} />
        <p className="text-xs text-ink-muted">Ein Anlagegut lässt sich nur ohne gebuchte AfA und ohne Abgang stornieren. Beträge und Datum sind unveränderlich; zur Korrektur stornieren und neu anlegen.</p>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Begründung (10 bis 500 Zeichen)</span>
          <textarea value={reason} required minLength={10} maxLength={500} rows={2} onChange={(e) => setReason(e.target.value)} className={inputCls} />
        </label>
        <ErrorBanner message={error ?? undefined} />
        {done && (
          <p role="status" className="text-sm text-seal">
            {done}
          </p>
        )}
        <Button type="submit" variant="danger-quiet" disabled={busy || !enabled || reason.trim().length < 10}>
          {busy ? "Storniert…" : "Stornieren"}
        </Button>
        <ConfirmDialog
          ref={dialog}
          tone="danger"
          title="Anlagegut stornieren?"
          message="Das Anlagegut gilt danach als nie angelegt und fällt aus Verzeichnis und Auswertungen. Das kann nicht zurückgenommen werden; zur Korrektur legen Sie es neu an."
          confirmLabel="Stornieren"
          busy={busy}
          onConfirm={submit}
        />
      </form>
    </details>
  );
}
