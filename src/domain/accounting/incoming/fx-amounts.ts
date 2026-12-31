/**
 * Beträge eines Eingangsbelegs in Fremdwährung in Euro (rein, ohne Datenbank). Umgerechnet wird nur mit dem am Beleg
 * gespeicherten Kurs; Rundungsregel wie überall im Tool (`toEurCents`). Das Brutto ist führend: je Steuerzeile werden Brutto
 * und Steuer umgerechnet, das Netto ist die Differenz, und die größte Zeile nimmt den Rundungsrest auf.
 */
import { toEurCents } from "@/domain/fx/convert";
import type { SkontoTerm } from "@/domain/incoming/skonto";

export const FX_RATE_SOURCES = ["BMF_MONTHLY", "ECB_DAILY", "MANUAL"] as const;
export type IncomingFxSource = (typeof FX_RATE_SOURCES)[number];

/** Beträge in der Belegwährung und der Kurs (Einheiten der Fremdwährung je EUR, Micros). */
export interface IncomingFx {
  currency: string;
  grossCents: number;
  rateMicros: number;
  /** Tag bzw. Monatserster des Kurses. */
  rateDate: Date | null;
  source: IncomingFxSource;
}

interface FxRow {
  fxCurrency: string | null;
  fxRateMicros: number | null;
  fxRateDate: Date | null;
  fxRateSource: string | null;
}

/** Kurs des Belegs; null ohne Kurs, bei Euro oder wenn der Kurs zu einer anderen Währung gehört. */
export function incomingFxOf(row: FxRow, currency: string | null, grossCents: number | null): IncomingFx | null {
  if (currency === null || currency === "EUR" || grossCents === null || row.fxRateMicros === null || row.fxCurrency !== currency) return null;
  return { currency, grossCents, rateMicros: row.fxRateMicros, rateDate: row.fxRateDate, source: FX_RATE_SOURCES.find((s) => s === row.fxRateSource) ?? "MANUAL" };
}

/** Steuerzeilen in Euro; ergeben die Zeilen das Belegbrutto, ergeben sie umgerechnet genau das Euro-Brutto. */
export function taxLinesInEur<T extends { netCents: number; taxCents: number }>(lines: readonly T[], fx: Pick<IncomingFx, "grossCents" | "rateMicros"> | null): T[] {
  if (fx === null || lines.length === 0) return lines.map((l) => ({ ...l }));
  const out = lines.map((l) => {
    const taxCents = toEurCents(l.taxCents, fx.rateMicros);
    return { ...l, taxCents, netCents: toEurCents(l.netCents + l.taxCents, fx.rateMicros) - taxCents };
  });
  if (lines.reduce((s, l) => s + l.netCents + l.taxCents, 0) === fx.grossCents) {
    const rest = toEurCents(fx.grossCents, fx.rateMicros) - out.reduce((s, l) => s + l.netCents + l.taxCents, 0);
    const largest = out.reduce((a, b) => (Math.abs(b.netCents) > Math.abs(a.netCents) ? b : a));
    largest.netCents += rest;
  }
  return out;
}

/** Skontostufen: ein fester Basisbetrag steht in der Belegwährung. */
export function skontoTermsInEur(terms: readonly SkontoTerm[], fx: IncomingFx | null): SkontoTerm[] {
  return terms.map((t) => (fx === null || t.basisCents === null ? t : { ...t, basisCents: toEurCents(t.basisCents, fx.rateMicros) }));
}

/** Liegt der gezahlte Betrag höchstens `maxBasisPoints` neben dem offenen Betrag? */
export function withinFxTolerance(openCents: number, paidCents: number, maxBasisPoints: number): boolean {
  return Math.abs(openCents - paidCents) * 10_000 <= openCents * maxBasisPoints;
}
