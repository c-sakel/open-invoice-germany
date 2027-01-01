"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { saveIncomingFxRateAction } from "@/app/actions/accounting-incoming";
import { inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { toEurCents } from "@/domain/fx/convert";
import { formatRate, parseRateMicros } from "@/domain/fx/decimal";
import { formatCents } from "@/lib/money";
import type { ForeignReceiptDto } from "./incoming-accounting-core";
import { foreignMoney } from "./incoming-ui";

function parseRate(raw: string): number | null {
  try {
    return parseRateMicros(raw);
  } catch {
    return null;
  }
}

/** „Durchschnittskurs 03/2026“, „Tageskurs vom 12.03.2026“ */
function sourceText(rate: { source: string; day: string | null }): string {
  if (rate.source === "MANUAL" || rate.day === null) return "selbst eingetragen";
  const [year, month, day] = rate.day.split("-");
  return rate.source === "BMF_MONTHLY" ? `Durchschnittskurs ${month}/${year}` : `Tageskurs vom ${day}.${month}.${year}`;
}

/**
 * Beleg in Fremdwaehrung: sagt, wie viel er in Euro ist, und laesst den Kurs bestaetigen oder aendern. Gerechnet wird mit
 * derselben Regel wie beim Buchen; gespeichert wird nur der Kurs.
 */
export function IncomingFxRate({ id, fx, booked, creditNote = false }: { id: string; fx: ForeignReceiptDto; booked: boolean; creditNote?: boolean }) {
  const { current, proposal } = fx;
  const mayEdit = useMayEdit();
  const router = useRouter();
  const helpId = useId();
  const [editing, setEditing] = useState(current === null);
  const [raw, setRaw] = useState(() => {
    const rate = current ?? proposal;
    return rate === null ? "" : formatRate(rate.rateMicros, "de-DE");
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const micros = parseRate(raw);
  const original = `${creditNote ? "Gutschrift" : "Rechnung"} über ${foreignMoney(fx.grossCents, fx.currency)}`;

  async function save() {
    if (micros === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await saveIncomingFxRateAction(id, { rateMicros: micros });
      if (r.ok) {
        setEditing(false);
        router.refresh();
      } else setError(r.error);
    } catch {
      setError("Der Kurs konnte nicht gespeichert werden.");
    } finally {
      setBusy(false);
    }
  }

  const fixed = booked || !mayEdit;
  if (current === null && !mayEdit) return null;
  if (current !== null && (fixed || !editing)) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md bg-well px-3 py-2">
        <p className="min-w-0 text-ink">
          {original}, das sind <strong className="tabular-nums">{formatCents(toEurCents(fx.grossCents, current.rateMicros))}</strong>{" "}
          <span className="text-ink-muted">
            (Kurs {formatRate(current.rateMicros, "de-DE")}, {sourceText(current)})
          </span>
        </p>
        {fixed ? null : (
          <button type="button" onClick={() => setEditing(true)} className="font-medium text-pen underline hover:text-pen-strong">
            Kurs ändern
          </button>
        )}
        {fixed ? null : (
          <p className="w-full text-xs text-ink-muted">Kommt die Rechnung aus dem Ausland und steht keine deutsche Umsatzsteuer darauf? Dann unten bei „Umsatzsteuer“ einen Eintrag mit § 13b wählen.</p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-md bg-pen-wash p-3">
      <p className="text-ink" aria-live="polite">
        {original}
        {micros === null ? null : (
          <>
            , das sind <strong className="tabular-nums">{formatCents(toEurCents(fx.grossCents, micros))}</strong>
          </>
        )}
      </p>
      <label className="block">
        <span className="mb-1 block font-medium text-ink-soft">Kurs: So viele {fx.currency} sind 1 Euro</span>
        <input className={`${inputCls} w-full max-w-40`} inputMode="decimal" placeholder="z. B. 1,0840" value={raw} aria-invalid={raw.trim() !== "" && micros === null} aria-describedby={helpId} onChange={(e) => setRaw(e.target.value)} />
        <span id={helpId} className="mt-1 block text-xs text-ink-muted">
          {raw.trim() !== "" && micros === null
            ? "Bitte eine Zahl mit höchstens 6 Nachkommastellen eintragen, z. B. 1,0840."
            : proposal === null
              ? `Für ${fx.currency} ist kein Kurs gespeichert.`
              : micros === proposal.rateMicros
                ? `Vorschlag: ${sourceText(proposal)}`
                : `Vorschlag war ${formatRate(proposal.rateMicros, "de-DE")} (${sourceText(proposal)}).`}
          {proposal === null ? (
            <>
              {" "}
              <AllowedLink href="/einstellungen/kurse" className="font-medium text-pen underline">
                Wechselkurse abrufen
              </AllowedLink>
            </>
          ) : null}
        </span>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy || micros === null} onClick={() => void save()}>
          {busy ? "Wird gespeichert …" : "Kurs übernehmen"}
        </Button>
        {current !== null ? (
          <Button variant="quiet" disabled={busy} onClick={() => { setRaw(formatRate(current.rateMicros, "de-DE")); setEditing(false); }}>
            Abbrechen
          </Button>
        ) : null}
      </div>
      <details className="text-xs text-ink-muted">
        <summary className="w-fit cursor-pointer font-medium">Welcher Kurs gilt?</summary>
        <p className="mt-1">
          Für die Umsatzsteuer gilt der Durchschnittskurs des Monats (§ 16 Abs. 6 UStG). Den Tageskurs oder den Kurs der Kreditkarte darf nur nehmen, wem das Finanzamt es erlaubt hat. Bucht die Bank einen anderen Betrag ab, wird der Unterschied beim Verknüpfen der Zahlung als Kursdifferenz gebucht.
        </p>
      </details>
      {error ? (
        <p role="alert" className="text-stamp">
          {error}
        </p>
      ) : null}
    </div>
  );
}
