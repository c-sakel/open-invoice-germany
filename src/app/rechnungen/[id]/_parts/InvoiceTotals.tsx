// src/app/rechnungen/[id]/_parts/InvoiceTotals.tsx
import { formatCents } from "@/lib/money";
import { formatTaxPercent } from "@/lib/tax-rate";
import { deDate, type DeductionSummary, type TaxBreakdownRow } from "./invoice-view-model";

/** Summenblock einer Rechnung (Phase 11d, Task 3) — unveraendert aus der frueheren
 *  `page.tsx` (Belegrabatt/-aufschlag, Netto, USt je Satz, Gesamt/Gesamtleistung,
 *  Abzugsblock der Schlussrechnung mit Restbetrag). */
export function InvoiceTotals({
  currency,
  type,
  hasDocumentAdjustment,
  documentDiscountTotalCents,
  documentChargeTotalCents,
  documentChargeReason,
  netTotalCents,
  breakdown,
  grossTotalCents,
  roundingCents = 0,
  payableBase,
  deductionsByInvoice,
  hideTax = false,
}: {
  currency: string;
  type: string;
  hasDocumentAdjustment: boolean;
  documentDiscountTotalCents: number;
  documentChargeTotalCents: number;
  documentChargeReason: string | null;
  netTotalCents: number;
  breakdown: TaxBreakdownRow[];
  grossTotalCents: number;
  /** Rundungsbetrag BT-114 (nur Brutto-Eingabe); 0 = keine Zeile. */
  roundingCents?: number;
  payableBase: number;
  deductionsByInvoice: Map<string, DeductionSummary>;
  /** Kleinunternehmer (§ 19 UStG): keine Netto- und Steuerzeile. */
  hideTax?: boolean;
}) {
  return (
    <div className="ml-auto max-w-xs space-y-1 text-sm">
      {hasDocumentAdjustment && (
        <>
          {/* Gutschriften spiegeln die Betraege (negativ). Anzeige vorzeichenrichtig
              (analog invoice-pdf.ts); der Grund gehoert nur zum Aufschlag. */}
          {documentDiscountTotalCents !== 0 && (
            <div className="flex justify-between text-ink-soft">
              <span>Belegrabatt</span>
              <span className="tabular">{formatCents(-documentDiscountTotalCents, currency)}</span>
            </div>
          )}
          {documentChargeTotalCents !== 0 && (
            <div className="flex justify-between text-ink-soft">
              <span>Belegaufschlag{documentChargeReason ? ` (${documentChargeReason})` : ""}</span>
              <span className="tabular">{formatCents(documentChargeTotalCents, currency)}</span>
            </div>
          )}
        </>
      )}
      {!hideTax && (
        <div className="flex justify-between">
          <span className="text-ink-soft">Netto</span>
          <span className="tabular font-medium">{formatCents(netTotalCents, currency)}</span>
        </div>
      )}
      {breakdown
        .filter((b) => b.taxCents !== 0)
        .map((b) => (
          <div key={b.taxRate} className="flex justify-between text-ink-soft">
            <span>zzgl. {formatTaxPercent(b.taxRate)} USt</span>
            <span className="tabular">{formatCents(b.taxCents, currency)}</span>
          </div>
        ))}
      <div className="flex justify-between border-t border-rule pt-1 text-base font-semibold">
        <span>{type === "FINAL" ? "Gesamtleistung" : "Gesamt"}</span>
        <span className="tabular">{formatCents(grossTotalCents, currency)}</span>
      </div>
      {roundingCents !== 0 && type !== "FINAL" && (
        <>
          <div className="flex justify-between text-ink-soft">
            <span>Rundungsbetrag</span>
            <span className="tabular">{formatCents(roundingCents, currency)}</span>
          </div>
          <div className="flex justify-between border-t border-rule pt-1 text-base font-semibold">
            <span>Zahlbetrag</span>
            <span className="tabular">{formatCents(payableBase, currency)}</span>
          </div>
        </>
      )}
      {type === "FINAL" && deductionsByInvoice.size > 0 && (
        <>
          {[...deductionsByInvoice.values()].map((d) => (
            <div key={d.number} className="flex justify-between text-ink-soft">
              <span>
                abzüglich Abschlagsrechnung {d.number} vom {deDate(d.issueDate)}
              </span>
              <span className="tabular">
                −{formatCents(d.grossCents, currency)} {hideTax ? "" : `(enthaltene USt ${formatCents(d.taxCents, currency)})`}
              </span>
            </div>
          ))}
          <div className="flex justify-between border-t border-rule pt-1 text-base font-semibold">
            <span>Restbetrag</span>
            <span className="tabular">{formatCents(payableBase, currency)}</span>
          </div>
        </>
      )}
    </div>
  );
}
