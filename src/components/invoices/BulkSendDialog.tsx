"use client";

/**
 * Ausgewaehlte Rechnungen per E-Mail senden: erst zeigen, wer was bekommt und was nicht geht, dann Rechnung fuer
 * Rechnung senden, am Ende das Ergebnis. Je Rechnung eine eigene Anfrage: Der Fortschritt ist sichtbar, und keine
 * Anfrage laeuft in eine Zeitgrenze. Gegen doppelten Versand prueft der Server (Zahl der Versandprotokolle).
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { RowPaymentDialog } from "@/components/list/RowPaymentDialog";
import { Button } from "@/components/ui/Button";
import type { BulkSendItemResult, BulkSendPreview, BulkSendPreviewItem } from "@/domain/email/bulk-send";
import { BULK_CANCEL_MAX } from "@/schemas/bulk-limits";

type Result = Pick<BulkSendItemResult, "id" | "ok" | "text">;

const labelOf = (i: BulkSendPreviewItem) => `${i.number ?? "Entwurf"}, ${i.customerName}`;
const invoices = (n: number) => (n === 1 ? "1 Rechnung" : `${n} Rechnungen`);

async function postJson(url: string, body: unknown): Promise<{ ok: boolean; json: Record<string, unknown> }> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { ok: res.ok, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

export function BulkSendDialog({ ids, onDone }: { ids: string[]; onDone: () => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<BulkSendPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [results, setResults] = useState<Result[] | null>(null);
  const [sending, setSending] = useState(false);
  /** Sofort gesetzt, nicht erst nach dem naechsten Zeichnen: Ein Doppelklick startet keinen zweiten Lauf. */
  const running = useRef(false);
  const visible = useRef(false);
  const stop = useRef(false);

  async function start() {
    visible.current = true;
    setOpen(true);
    // Der vorige Lauf endet gerade noch: seinen Stand zeigen statt einen neuen zu beginnen.
    if (running.current) return;
    stop.current = false;
    setPreview(null);
    setError(null);
    setResults(null);
    try {
      const { ok, json } = await postJson("/api/invoices/bulk-send/preview", { ids });
      if (!ok) {
        setError(typeof json.error === "string" ? json.error : "Die Angaben ließen sich nicht laden.");
        return;
      }
      const p = json as unknown as BulkSendPreview;
      setPreview(p);
      setChosen(new Set(p.items.filter((i) => i.preselected).map((i) => i.id)));
    } catch {
      setError("Die Angaben ließen sich nicht laden.");
    }
  }

  // Erst beim Schliessen auffrischen: Ohne Auswahl verschwindet die Leiste samt diesem Dialog und seinem Ergebnis.
  function finish() {
    onDone();
    router.refresh();
  }
  function close() {
    visible.current = false;
    setOpen(false);
    // Laeuft der Versand noch, endet er nach der aktuellen Rechnung; `send` frischt dann auf.
    if (running.current) stop.current = true;
    else if (results) finish();
  }

  async function send() {
    if (running.current || !preview) return;
    running.current = true;
    setSending(true);
    const list = preview.items.filter((i) => i.sendable && chosen.has(i.id));
    const done: Result[] = [];
    setResults([]);
    for (const item of list) {
      if (stop.current) {
        done.push({ id: item.id, ok: false, text: "Nicht gesendet, du hast vorher beendet." });
        continue;
      }
      try {
        const { ok, json } = await postJson("/api/invoices/bulk-send", { items: [{ id: item.id, to: item.to, logCount: item.logCount }] });
        const r = (json.items as Result[] | undefined)?.[0];
        done.push(ok && r ? r : { id: item.id, ok: false, text: typeof json.error === "string" && json.error !== "MAIL_NOT_CONFIGURED" ? json.error : "Versand fehlgeschlagen." });
      } catch {
        done.push({ id: item.id, ok: false, text: "Keine Antwort vom Server. Bitte im Verlauf der Rechnung nachsehen." });
      }
      setResults([...done]);
    }
    setResults([...done]);
    running.current = false;
    setSending(false);
    if (!visible.current) finish();
  }

  function toggle(id: string) {
    setChosen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  const n = preview?.items.filter((i) => i.sendable && chosen.has(i.id)).length ?? 0;
  const tooMany = ids.length > BULK_CANCEL_MAX;
  const good = results?.filter((r) => r.ok).length ?? 0;
  return (
    <>
      <Button variant="secondary" size="sm" disabled={tooMany} title={tooMany ? `Höchstens ${BULK_CANCEL_MAX} auf einmal.` : undefined} onClick={() => void start()}>
        Senden
      </Button>
      <RowPaymentDialog open={open} onClose={close} wide title={results ? (sending ? "Wird gesendet" : "Ergebnis") : "Rechnungen senden"}>
        {error === "MAIL_NOT_CONFIGURED" ? (
          <p className="text-sm text-ink">
            Der E-Mail-Versand ist noch nicht eingerichtet.{" "}
            <Link href="/einstellungen/email" className="font-medium text-pen underline">
              Jetzt einrichten
            </Link>
          </p>
        ) : error ? (
          <p role="alert" className="text-sm text-stamp">
            {error}
          </p>
        ) : !preview ? (
          <p className="text-sm text-ink-muted">Angaben werden geladen …</p>
        ) : results ? (
          <div className="space-y-3 text-sm">
            <p role="status" className="font-medium text-ink">
              {sending ? `${results.length} von ${n} erledigt. Bitte offen lassen.` : `${good} von ${results.length} gesendet`}
            </p>
            <ul className="max-h-[50dvh] space-y-1.5 overflow-y-auto">
              {[...results.filter((r) => !r.ok), ...results.filter((r) => r.ok)].map((r) => {
                const item = preview.items.find((i) => i.id === r.id);
                return (
                  <li key={r.id} className="break-words">
                    <span aria-hidden="true" className={r.ok ? "text-ledger" : "text-seal"}>
                      {r.ok ? "✓" : "–"}{" "}
                    </span>
                    <Link href={`/rechnungen/${r.id}#verlauf`} className="font-medium text-ink hover:underline">
                      {item ? labelOf(item) : "Rechnung"}
                    </Link>
                    {": "}
                    {r.text}
                  </li>
                );
              })}
            </ul>
            <Button variant={sending ? "secondary" : "primary"} className="min-h-11 w-full" onClick={close}>
              {sending ? "Nach dieser Rechnung beenden" : "Fertig"}
            </Button>
          </div>
        ) : (
          <form
            className="space-y-4 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <ul className="max-h-[50dvh] divide-y divide-rule overflow-y-auto border-y border-rule">
              {preview.items.map((i) => (
                <li key={i.id}>
                  <label className={`flex min-h-11 items-start gap-3 py-2 ${i.sendable ? "cursor-pointer" : ""}`}>
                    <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 sm:h-4 sm:w-4" disabled={!i.sendable} checked={i.sendable && chosen.has(i.id)} onChange={() => toggle(i.id)} />
                    <span className="min-w-0">
                      <span className={`block break-words font-medium ${i.sendable ? "text-ink" : "text-ink-muted"}`}>{labelOf(i)}</span>
                      {i.to ? <span className="block break-all text-ink-soft">{i.to}</span> : null}
                      {i.note ? <span className={`block ${i.sendable ? "text-ink-muted" : "text-stamp"}`}>{i.note}</span> : null}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {preview.missing.length > 0 ? <p className="text-stamp">{preview.missing.length} ausgewählte gibt es nicht mehr.</p> : null}
            <p className="text-ink-muted">
              Jeder Kunde bekommt eine eigene E-Mail mit der Standardvorlage und den üblichen Anhängen, Absender {preview.from}. Text ändern geht beim Senden einer einzelnen Rechnung.
            </p>
            <Button variant="primary" type="submit" className="min-h-11 w-full" disabled={n === 0}>
              {n === 0 ? "Keine Rechnung ausgewählt" : `${invoices(n)} senden`}
            </Button>
          </form>
        )}
      </RowPaymentDialog>
    </>
  );
}
