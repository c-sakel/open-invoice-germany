"use client";

import Link from "next/link";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { archiveCashBookAction, createCashBookAction } from "@/app/actions/accounting-cash";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";

export interface CashBookRowDto {
  id: string;
  name: string;
  accountNumber: number;
  archived: boolean;
  balanceCents: number;
}

function ArchiveButton({ book, enabled }: { book: CashBookRowDto; enabled: boolean }) {
  const router = useRouter();
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function confirm() {
    setError(null);
    start(async () => {
      const r = await archiveCashBookAction({ cashBookId: book.id });
      if (!r.ok) return setError(r.error);
      dialog.current?.close();
      router.refresh();
    });
  }

  return (
    <>
      <Button variant="danger-quiet" size="sm" disabled={!enabled || busy} onClick={() => dialog.current?.open()}>
        Archivieren
      </Button>
      <ConfirmDialog
        ref={dialog}
        title={`Kassenbuch „${book.name}“ archivieren?`}
        message={
          <div className="space-y-2">
            <p>Ein archiviertes Kassenbuch nimmt keine Einträge mehr an. Archivieren ist nur bei einem Bestand von 0,00 EUR möglich.</p>
            <ErrorBanner message={error ?? undefined} />
          </div>
        }
        confirmLabel="Archivieren"
        tone="danger"
        busy={busy}
        onConfirm={confirm}
      />
    </>
  );
}

/** Kassenbücher der Firma mit Bestand, Anlegen (Name, optional vorhandenes Geldkonto) und Archivieren. */
export function CashBookManager({ books, enabled, initialKey }: { books: readonly CashBookRowDto[]; enabled: boolean; initialKey: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [name, setName] = useState("");
  const [account, setAccount] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Je Formularaufruf eine Idempotenz-Id: nach Erfolg oder eindeutiger Ablehnung neu, nach Netzfehler bleibt sie (Wiederholung = Replay).
  const [key, setKey] = useState(initialKey);

  function create(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const number = account.trim() === "" ? null : Number(account);
    if (number !== null && !Number.isInteger(number)) return setError("Konto: ganze Zahl von 1 bis 99999999");
    start(async () => {
      let r;
      try {
        r = await createCashBookAction({ name, ...(number !== null ? { accountNumber: number } : {}), idempotencyKey: key });
      } catch {
        return setError("Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.");
      }
      if (!r.ok) {
        setKey(newUuid());
        return setError(r.error);
      }
      setKey(newUuid());
      setName("");
      setAccount("");
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      {books.length === 0 ? (
        <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm text-ink-soft">Es gibt noch kein Kassenbuch.</p>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)]">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <caption className="sr-only">Kassenbücher</caption>
            <thead className="border-b border-rule text-xs text-ink-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 font-medium">Konto</th>
                <th className="px-3 py-2 text-right font-medium">Bestand</th>
                <th className="px-3 py-2 font-medium">Aktion</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {books.map((b) => (
                <tr key={b.id}>
                  <td className="px-3 py-2">
                    <Link href={`/buchhaltung/kasse/${b.id}`} className="font-medium text-pen hover:underline">
                      {b.name}
                    </Link>
                    {b.archived && <span className="ml-1.5 rounded bg-well px-1.5 py-0.5 text-xs">archiviert</span>}
                  </td>
                  <td className="px-3 py-2 tabular-nums">{b.accountNumber}</td>
                  <td className={`px-3 py-2 text-right tabular-nums ${b.balanceCents < 0 ? "text-stamp" : ""}`}>{formatCents(b.balanceCents)}</td>
                  <td className="px-3 py-2">{!b.archived && <ArchiveButton book={b} enabled={enabled} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form onSubmit={create} className="max-w-xl space-y-3 rounded-[var(--radius-card)] bg-sheet p-4 shadow-[var(--shadow-card)]" aria-label="Kassenbuch anlegen">
        <h2 className="text-[15px] font-semibold">Kassenbuch anlegen</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Name</span>
            <input value={name} required maxLength={60} onChange={(e) => setName(e.target.value)} className={inputCls} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Konto (optional)</span>
            <input inputMode="numeric" value={account} onChange={(e) => setAccount(e.target.value)} placeholder="Kassenkonto der DATEV-Einstellungen" className={inputCls} />
          </label>
        </div>
        <ErrorBanner message={error ?? undefined} />
        <Button type="submit" variant="primary" disabled={busy || !enabled || name.trim() === ""}>
          {busy ? "Legt an…" : "Kassenbuch anlegen"}
        </Button>
      </form>
    </div>
  );
}
