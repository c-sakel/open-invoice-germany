/**
 * Kleinunternehmerregelung (§ 19 UStG): gemeinsame Regeln fuer Editor, Seiten und MCP. Rein, ohne
 * Datenbankzugriff, damit Browser und Server dieselbe Rechnung verwenden.
 *
 * Kleinunternehmer pflegen Endpreise (`Product.priceIncludesTax`): genau dieser Betrag steht auf dem Beleg, ohne
 * Aufschlag und ohne Steuer. Beim Wechsel zur Regelbesteuerung bleibt der Endpreis gleich, die Umsatzsteuer wird
 * dann herausgerechnet. Netto gepflegte Produkte behalten umgekehrt ihren Endpreis.
 */
import type { TaxScheme } from "@/schemas";
import { MAX_UNIT_PRICE_MILLI_CENTS, milliCentsToCents, mulDivRoundHalfUp, normalizeMilli } from "@/lib/money";

/** Steuerschema fuer neue Belege. Das Haekchen "Kleinunternehmer" gilt auch, wenn das Standardschema noch auf Regelbesteuerung steht. */
export function effectiveTaxScheme(org: { smallBusiness?: boolean | null; defaultTaxScheme?: string | null }): TaxScheme {
  const scheme = (org.defaultTaxScheme || "REGULAR") as TaxScheme;
  return org.smallBusiness && scheme === "REGULAR" ? "KLEINUNTERNEHMER" : scheme;
}

/** Lieferscheine tragen kein Steuerschema: nur die Kleinunternehmerregelung veraendert dort Preis und Steuersatz. */
export function deliveryNoteScheme(org: { smallBusiness?: boolean | null; defaultTaxScheme?: string | null }): TaxScheme {
  return effectiveTaxScheme(org) === "KLEINUNTERNEHMER" ? "KLEINUNTERNEHMER" : "REGULAR";
}

/** Haekchen und Standardschema widersprechen sich nach dem Speichern nicht mehr. */
export function syncSmallBusiness<T extends { smallBusiness: boolean; defaultTaxScheme: TaxScheme }>(v: T): T {
  const defaultTaxScheme = effectiveTaxScheme(v);
  return { ...v, defaultTaxScheme, smallBusiness: v.smallBusiness || defaultTaxScheme === "KLEINUNTERNEHMER" };
}

export interface ProductPrice {
  netPriceCents: number;
  taxRate: number;
  /** true: `netPriceCents` ist der Endpreis. */
  priceIncludesTax?: boolean;
}

/** Endpreis des Produkts in Cent (bei Nettopflege Netto plus Steuersatz, kaufmaennisch gerundet). */
export function productEndPriceCents(p: ProductPrice): number {
  return p.priceIncludesTax ? p.netPriceCents : mulDivRoundHalfUp(p.netPriceCents, 100 + p.taxRate, 100);
}

/**
 * Preis je Einheit, mit dem ein Produkt in einen Beleg uebernommen wird. Aus einem Endpreis wird die Steuer mit bis
 * zu 5 Nachkommastellen herausgerechnet, damit der Endpreis auch bei groesseren Mengen stimmt.
 */
export function productPriceForScheme(p: ProductPrice, scheme: string): { unitNetPriceCents: number; unitNetPriceMilliCents: number | null } {
  const whole = (cents: number) => ({ unitNetPriceCents: cents, unitNetPriceMilliCents: null });
  if (scheme === "KLEINUNTERNEHMER") return whole(productEndPriceCents(p));
  // § 25a: der Preis ist immer der volle Verkaufspreis, Steuer wird nicht ausgewiesen.
  if (!p.priceIncludesTax || scheme === "DIFFERENZ") return whole(p.netPriceCents);
  const milli = normalizeMilli(mulDivRoundHalfUp(p.netPriceCents, 100_000, 100 + p.taxRate));
  if (milli === null || p.netPriceCents < 0 || milli > MAX_UNIT_PRICE_MILLI_CENTS) return whole(mulDivRoundHalfUp(p.netPriceCents, 100, 100 + p.taxRate));
  return { unitNetPriceCents: milliCentsToCents(milli), unitNetPriceMilliCents: milli };
}
