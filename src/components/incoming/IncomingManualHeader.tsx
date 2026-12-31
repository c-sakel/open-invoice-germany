"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { updateIncomingAction } from "@/app/eingang/actions";
import { Button } from "@/components/ui/Button";
import type { MergedSuggestion } from "@/domain/incoming/extract/merge";
import { formatIncomingMoney, formatIsoDay } from "./incoming-ui";
import { ManualFields, ManualHints, useManualMask } from "./ManualFields";
import { maskToManual, type MaskManual } from "./manual-mask";

export type ManualView = MaskManual;

interface Props {
  id: string;
  manual: ManualView | null;
  /** Nur in Neu und Geprüft änderbar. */
  editable: boolean;
  /** Belegtyp; er bestimmt mit, ob die Belegnummer Pflicht ist (`numberRequired`). */
  docType?: string;
  /** Zusammengeführte Ausleseergebnisse (Vorschläge). */
  merged?: MergedSuggestion | null;
  /** Vorschläge in leere Felder eintragen (nur für Belege ohne E-Rechnung). */
  prefill?: boolean;
  /** Naechster Beleg ohne Angaben (Buchhaltung aus): Danach geht es dort weiter. */
  nextHref?: string | null;
}

/**
 * Kopfdaten von Hand für Belege ohne lesbare Nummer und Betrag (PDF/Bild). Vorschläge aus dem Auslesen füllen nur leere Felder und
 * tragen ihre Herkunft; eine Übernahme gibt es erst mit dem Speichern. Alle Werte sind als „von Hand“ gekennzeichnet.
 */
export function IncomingManualHeader({ id, manual, editable, docType = "INVOICE", merged = null, prefill = false, nextHref = null }: Props) {
  const router = useRouter();
  const mask = useManualMask(manual, merged, prefill);
  const { s, initial } = mask;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(value: unknown, extractionId?: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await updateIncomingAction(id, { manual: value, ...(extractionId ? { extractionId } : {}) });
      if (!r.ok) setError(r.error);
      else if (value !== null && nextHref) router.push(nextHref);
      else {
        // Der Block klappt nach dem Speichern zu: Der Fokus geht auf die Zusammenfassung des Belegs.
        document.getElementById("beleg-kurz")?.focus();
        router.refresh();
      }
    } catch {
      setError("Die Angaben konnten nicht gespeichert werden.");
    } finally {
      setBusy(false);
    }
  }

  function save() {
    const r = maskToManual(s);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    void send(r.manual, initial.extractionId ?? undefined);
  }

  return (
    <section aria-label="Angaben zum Beleg" className="space-y-3 rounded-md border border-rule bg-paper p-4 text-sm">
      <h2 className="text-base font-medium text-ink">Angaben zum Beleg</h2>
      <p className="text-xs text-ink-muted">Diese Angaben stehen nicht lesbar in der Datei. Sie werden als von Hand eingetragen gekennzeichnet, die Originaldatei bleibt unverändert.</p>
      {!editable ? (
        <div className="space-y-1 text-ink-soft">
          <p className="text-xs text-ink-muted">Gesperrt — zuerst zurücksetzen.</p>
          {manual ? (
            <p className="break-words">
              {manual.supplierName} · {manual.number ? `Nr. ${manual.number} · ` : ""}{formatIsoDay(manual.issueDate)} · {formatIncomingMoney(manual.grossCents, manual.currency)}
              {manual.dueDate ? ` · fällig ${formatIsoDay(manual.dueDate)}` : ""} <span className="text-ink-muted">(von Hand)</span>
            </p>
          ) : (
            <p>Keine Angaben erfasst.</p>
          )}
        </div>
      ) : (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          {Object.keys(initial.origins).length > 0 ? (
            <p role="note" className="rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-ink sm:col-span-2">
              Die markierten Felder sind Vorschläge aus dem Auslesen und noch nicht übernommen. Bitte mit dem Beleg abgleichen.
            </p>
          ) : null}
          <ManualHints mask={mask} />
          <ManualFields mask={mask} docType={docType} />

          <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
            <Button variant="primary" type="submit" disabled={busy}>
              {nextHref ? "Speichern und nächster" : "Angaben speichern"}
            </Button>
            {manual ? (
              <Button variant="quiet" disabled={busy} onClick={() => void send(null)}>
                Angaben zurücknehmen
              </Button>
            ) : null}
          </div>
        </form>
      )}
      <p role="alert" className={error ? "rounded-md border border-red-300 bg-red-50 px-3 py-2 text-red-900" : "sr-only"}>
        {error}
      </p>
    </section>
  );
}
