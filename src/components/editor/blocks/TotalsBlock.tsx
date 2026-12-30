"use client";

/**
 * Summenblock (Phase 11c, Task 5): Zwischensumme (Positionen vor Beleg-Rabatt/-
 * Aufschlag), Rabatt/Aufschlag, Netto, USt je Satz, Brutto fett, Skonto-Hinweis
 * (aus `skonto1/2`, nur INVOICE — `documentDiscountPercent`/`skonto1/2` existieren im
 * Draft zwar fuer alle Modi, aber nur `toInvoicePayload` sendet Skonto ueberhaupt,
 * `MoreOptions` zeigt die Skonto-Felder ebenfalls nur bei INVOICE), Fehlertext aus
 * `totals.error` (ungueltige Positionsmenge/-preis, siehe `computeDraftTotals`).
 *
 * Zeigt die USt AUFGESCHLUESSELT je Steuersatz (`totals.taxRows`, nicht EINE
 * kombinierte USt-Zeile) — Brief verlangt "USt je Satz".
 */
import type { DraftState } from "@/lib/editor/draft";
import type { DraftTotals } from "@/lib/editor/totals";
import { fromCents } from "@/lib/editor/parse";
import { formatTaxRate } from "@/lib/tax-rate";
import { SMALL_AMOUNT_LIMIT_CENTS } from "@/domain/invoice/checks";
import { useEditorCurrencySymbol } from "../currency-context";

function euro(symbol: string, cents: number): string {
  return `${fromCents(cents)} ${symbol}`;
}

/** Reiner Anzeigetext aus den rohen Skonto-Eingabefeldern (`MoreOptions`) — bewusst
 *  NICHT ueber `skontoTerms` (`@/lib/pricing/skonto`), die ein konkretes `issueDate`
 *  braucht: ein Entwurf hat vor dem ersten Speichern/Festschreiben noch kein
 *  Rechnungsdatum, gegen das sich eine Frist berechnen liesse. */
function skontoHint(draft: DraftState): string | null {
  const parts: string[] = [];
  if (draft.skonto1Percent.trim() && draft.skonto1Days.trim()) {
    parts.push(`${draft.skonto1Percent} % Skonto bei Zahlung innerhalb ${draft.skonto1Days} Tagen`);
  }
  if (draft.skonto2Percent.trim() && draft.skonto2Days.trim()) {
    parts.push(`${draft.skonto2Percent} % Skonto bei Zahlung innerhalb ${draft.skonto2Days} Tagen`);
  }
  return parts.length ? parts.join(" · ") : null;
}

export function TotalsBlock({ totals, draft, smallAmount = false }: { totals: DraftTotals; draft: DraftState; smallAmount?: boolean }) {
  const sym = useEditorCurrencySymbol();
  if (totals.error) {
    return <div className="rounded-lg border border-stamp/30 bg-stamp/10 p-4 text-sm text-stamp">{totals.error}</div>;
  }

  // Kleinunternehmer: eine Summe, keine Steuer.
  const hideTax = draft.taxScheme === "KLEINUNTERNEHMER";
  const hint = draft.mode === "INVOICE" ? skontoHint(draft) : null;

  return (
    <div className="space-y-1 rounded-[var(--radius-card)] border border-rule bg-sheet p-4 text-sm text-ink-soft">
      <div className="flex justify-between">
        <span>Zwischensumme (Positionen)</span>
        <span className="tabular-nums">{euro(sym, totals.lineNetCents)}</span>
      </div>
      {totals.allowanceCents > 0 && (
        <div className="flex justify-between text-ink-muted">
          <span>Rabatt</span>
          <span className="tabular-nums">− {euro(sym, totals.allowanceCents)}</span>
        </div>
      )}
      {totals.chargeCents > 0 && (
        <div className="flex justify-between text-ink-muted">
          <span>Aufschlag</span>
          <span className="tabular-nums">+ {euro(sym, totals.chargeCents)}</span>
        </div>
      )}
      {!hideTax && (
        <>
          <div className="flex justify-between border-t border-rule pt-1">
            <span>Netto</span>
            <span className="tabular-nums font-medium">{euro(sym, totals.netCents)}</span>
          </div>
          {totals.taxRows.map((r) => (
            <div key={r.rate} className="flex justify-between text-ink-muted">
              <span>
                USt {formatTaxRate(r.rate)} % <span className="text-ink-muted">(Basis {euro(sym, r.baseCents)})</span>
              </span>
              <span className="tabular-nums">{euro(sym, r.taxCents)}</span>
            </div>
          ))}
        </>
      )}
      <div className="flex justify-between border-t border-rule pt-1 text-base font-semibold text-ink">
        <span>{hideTax ? "Gesamtbetrag" : "Brutto"}</span>
        <span className="tabular-nums">{euro(sym, totals.grossCents)}</span>
      </div>
      {hint && <p className="border-t border-rule pt-1 text-xs text-ink-muted">{hint}</p>}
      {smallAmount && (
        <p className="border-t border-rule pt-1 text-xs text-ink-muted">
          Kleinbetragsrechnung (§ 33 UStDV): Gesamtbetrag bis {euro(sym, SMALL_AMOUNT_LIMIT_CENTS)}. Nur eine Kennzeichnung — die Pflichtangaben bleiben unverändert.
        </p>
      )}
    </div>
  );
}
