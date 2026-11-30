"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import { linkReceiptAction } from "@/app/bankabgleich/accounting-actions";
import type { MissingReceiptRow } from "@/domain/accounting/bank/receipts";
import { incomingReasonLabel } from "./bank-view";
import type { OwnReceiptResultDto, TaxCodeOptionDto } from "./bank-accounting-core";
import { OwnReceiptForm } from "./OwnReceiptForm";

const dayFmt = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC" });
const fmtDay = (iso: string): string => dayFmt.format(new Date(`${iso}T00:00:00.000Z`));
const rowKey = (r: MissingReceiptRow): string => `${r.source}:${r.id}`;

interface Props {
  rows: MissingReceiptRow[];
  nextCursor: string | null;
  categories: Array<{ key: string; name: string }>;
  taxCodes: TaxCodeOptionDto[];
}

/** Buchungen mit Belegpflicht ohne Beleg: bestätigbare Vorschläge verknüpfen oder einen Eigenbeleg erstellen. */
export function MissingReceiptsList({ rows, nextCursor, categories, taxCodes }: Props) {
  const router = useRouter();
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [formFor, setFormFor] = useState<string | null>(null);

  async function link(r: MissingReceiptRow, incomingInvoiceId: string) {
    setBusy(`${rowKey(r)}:${incomingInvoiceId}`);
    setError(null);
    try {
      const res = await linkReceiptAction({
        ...(r.source === "BANK" ? { assignmentId: r.id } : { cashEntryId: r.id }),
        incomingInvoiceId,
        idempotencyKey: newUuid(),
      });
      if (res.ok) {
        setNotice(res.data.replayed ? "Der Beleg war bereits verknüpft." : "Beleg verknüpft.");
        router.refresh();
      } else setError(res.error);
    } catch {
      setError("Die Anfrage ist fehlgeschlagen.");
    } finally {
      setBusy(null);
    }
  }

  function done(r: OwnReceiptResultDto) {
    setFormFor(null);
    setNotice(
      r.linkProblem ?? (r.replayed ? "Der Eigenbeleg war bereits angelegt." : `Eigenbeleg ${r.reference} erstellt und verknüpft.`),
    );
    router.refresh();
  }

  if (rows.length === 0) {
    return <p className="rounded-md border border-rule bg-paper px-3 py-6 text-center text-sm text-ink-muted">Zu allen Buchungen mit Belegpflicht liegt ein Beleg vor.</p>;
  }

  return (
    <div className="space-y-3">
      <div aria-live="polite" className="space-y-2">
        {notice && <p className="rounded-md border border-rule bg-paper px-3 py-2 text-sm text-ink">{notice}</p>}
        {error && (
          <p role="alert" className="rounded-md border border-stamp/30 bg-stamp/10 px-3 py-2 text-sm text-stamp">
            {error}
          </p>
        )}
      </div>
      <ul className="space-y-2">
        {rows.map((r) => {
          const k = rowKey(r);
          return (
            <li key={k} className="space-y-2 rounded-md border border-rule bg-surface p-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-medium text-ink">
                  {fmtDay(r.day)} · {r.counterparty ?? "Unbekannt"} · {r.categoryName}
                  <span className="ml-2 rounded bg-well px-1.5 py-0.5 text-xs font-normal text-ink-muted">{r.source === "BANK" ? "Bank" : "Kasse"}</span>
                </p>
                <p className={`font-medium ${r.direction === "OUT" ? "text-stamp" : "text-ink"}`}>
                  {r.direction === "OUT" ? "−" : ""}
                  {formatCents(r.amountCents)}
                </p>
              </div>
              <p className="text-xs text-ink-muted">Seit {r.ageDays} Tagen ohne Beleg.</p>
              {r.suggestions.length > 0 ? (
                <ul aria-label="Vorschläge" className="space-y-1">
                  {r.suggestions.map((s) => (
                    <li key={s.incomingInvoiceId} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span>
                        <Link href={`/eingang/${encodeURIComponent(s.incomingInvoiceId)}`} className="underline">
                          {s.number ?? "ohne Nummer"}
                        </Link>{" "}
                        · {s.supplierName ?? "Lieferant unbekannt"} · {s.issueDate ? fmtDay(s.issueDate) : "ohne Datum"} · {formatCents(s.grossCents)}
                        {s.reasons.length > 0 ? ` · ${s.reasons.map(incomingReasonLabel).join(", ")}` : ""}
                      </span>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void link(r, s.incomingInvoiceId)}
                        className="font-medium text-pen underline hover:text-pen-strong disabled:opacity-50"
                      >
                        Verknüpfen
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-ink-muted">Kein passender Beleg mit gleichem Betrag gefunden. Belege erfassen Sie unter „Belege“.</p>
              )}
              {r.direction === "OUT" &&
                (formFor === k ? (
                  <OwnReceiptForm
                    target={{ source: r.source, id: r.id, day: r.day, amountCents: r.amountCents, counterparty: r.counterparty, categoryKey: r.categoryKey }}
                    categories={categories}
                    taxCodes={taxCodes}
                    onDone={done}
                    onCancel={() => setFormFor(null)}
                  />
                ) : (
                  <button type="button" onClick={() => setFormFor(k)} className="text-sm font-medium text-pen underline hover:text-pen-strong">
                    Eigenbeleg erstellen
                  </button>
                ))}
            </li>
          );
        })}
      </ul>
      {nextCursor && (
        <p className="text-sm">
          <Link href={`/buchhaltung/belege-fehlen?cursor=${encodeURIComponent(nextCursor)}`} className="underline">
            Weitere anzeigen →
          </Link>
        </p>
      )}
    </div>
  );
}
