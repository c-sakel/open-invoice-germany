/**
 * Steuersaetze in Prozent mit hoechstens zwei Nachkommastellen (19, 7, 25.5) — die eine Stelle fuer Rechnen,
 * Pruefen, Einlesen und Anzeigen. Gespeichert und uebertragen wird die Prozentzahl; gerechnet wird ausschliesslich
 * ueber ganze Basispunkte (25,5 % = 2550), nie mit dem Kommawert. Rein, damit Browser und Server gleich rechnen.
 */
import { mulDivRoundHalfUp } from "./money";

export const TAX_RATE_MAX = 100;
/** Obergrenze der freigegebenen Saetze je Organisation (Einstellungen → Belege): alle EU-Saetze eines Haendlers passen. */
export const MAX_TAX_RATES = 30;
const BP = 10_000;

/** Prozentsatz als ganze Basispunkte (25.5 -> 2550). */
export function rateBp(rate: number): number {
  return Math.round(rate * 100);
}

/** 0 bis 100, hoechstens zwei Nachkommastellen (25.555 ist kein Satz). */
export function isTaxRate(rate: number): boolean {
  return rate >= 0 && rate <= TAX_RATE_MAX && rateBp(rate) / 100 === rate;
}

/** Steuer auf ein Netto in Cent: round(net * satz), kaufmaennisch und vorzeichensymmetrisch. */
export function taxOf(netCents: number, rate: number): number {
  return mulDivRoundHalfUp(netCents, rateBp(rate), BP);
}

/** Brutto zu einem Netto in Cent (Netto plus Steuer). */
export function grossOf(netCents: number, rate: number): number {
  return netCents + taxOf(netCents, rate);
}

/** Netto aus einem Brutto herausgerechnet; `scale` = Untereinheiten je Cent (1 = Cent, 1000 = tausendstel Cent). */
export function netOfGross(grossCents: number, rate: number, scale = 1): number {
  return mulDivRoundHalfUp(grossCents, BP * scale, BP + rateBp(rate));
}

/**
 * Ganzzahlige Bruttofaktoren im Verhaeltnis 1 + Satz fuer Verteilungsgewichte. Nur ganze Saetze behalten den bisherigen
 * Faktor 100 + Satz, damit die Aufteilung bestehender Belege auch bei sehr grossen Betraegen gleich bleibt.
 */
export function grossFactors(rates: readonly number[]): number[] {
  return rates.every((r) => Number.isInteger(r)) ? rates.map((r) => 100 + r) : rates.map((r) => BP + rateBp(r));
}

/** Zahl ohne Prozentzeichen: "19", "25,5" (deutsch), "25.5" (englisch). */
export function formatTaxRate(rate: number, lang: "de" | "en" = "de"): string {
  const text = String(rateBp(rate) / 100);
  return lang === "en" ? text : text.replace(".", ",");
}

/** Mit Prozentzeichen: ganze Saetze "19%", sonst "25,5 %" (geschuetztes Leerzeichen, wie bei Betraegen) bzw. "25.5%". */
export function formatTaxPercent(rate: number, lang: "de" | "en" = "de"): string {
  return `${formatTaxRate(rate, lang)}${lang === "en" || Number.isInteger(rate) ? "" : "\u00a0"}%`;
}

/**
 * Eingabe mit Komma oder Punkt ("25,5", "25.50", "19 %"). Angehaengte Nullen sind erlaubt; mehr als zwei echte
 * Nachkommastellen, Werte ausserhalb 0 bis 100 und alles andere ergeben `null` (nie still runden).
 */
export function parseTaxRateInput(input: string): number | null {
  const m = /^(\d{1,3})(?:[.,](\d{1,6}))?\s*%?$/.exec(input.trim());
  if (!m) return null;
  const frac = (m[2] ?? "").replace(/0+$/, "");
  if (frac.length > 2) return null;
  const rate = Number(`${m[1]}.${frac || "0"}`);
  return isTaxRate(rate) ? rate : null;
}
