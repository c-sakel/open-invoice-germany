import { taxCodeByValue, type TaxCode } from "./codes";

/** Steuerfreie Gruppen im Schema REGULAR (Kategorie je Position): Schlüssel, die das zugeordnete Erlöskonto festlegen darf. */
const REGULAR_ZERO: Readonly<Record<string, readonly string[]>> = {
  G: ["UST0_NICHT_STEUERBAR", "UST0_AUSFUHR"],
  AE: ["UST0_IG_LEISTUNG", "UST0_13B"],
  K: ["UST0_IGL"],
  O: ["UST0_NICHT_STEUERBAR"],
};

/**
 * Steuerschlüssel der Ausgangsseite aus dem Steuerschema der Rechnung (taxRate in Prozent).
 * `accountTaxCode` = Steuerschlüssel des zugeordneten Erlöskontos; er entscheidet bei REGULAR ohne Steuer (Ware oder Dienstleistung).
 * null = nicht automatisch buchbar (REGULAR mit Satz 0 / Kategorie Z, DIFFERENZ, unbekannte Kombination): Klärung nötig.
 */
export function outgoingTaxCode(taxScheme: string, taxCategory: string, taxRate: number, accountTaxCode: string | null = null): TaxCode | null {
  const pick = (c: string): TaxCode | null => taxCodeByValue(c);
  switch (taxScheme) {
    case "REGULAR":
      if (taxRate === 0 && accountTaxCode !== null && REGULAR_ZERO[taxCategory]?.includes(accountTaxCode)) return pick(accountTaxCode);
      if (taxCategory !== "S") return null;
      if (taxRate === 19) return pick("UST19");
      if (taxRate === 7) return pick("UST7");
      return null;
    case "AUSFUHR":
      return taxCategory === "G" && taxRate === 0 ? pick("UST0_AUSFUHR") : null;
    case "IG_LIEFERUNG":
      return taxCategory === "K" && taxRate === 0 ? pick("UST0_IGL") : null;
    case "IG_LEISTUNG":
      return taxCategory === "AE" && taxRate === 0 ? pick("UST0_IG_LEISTUNG") : null;
    case "REVERSE_CHARGE":
      return taxCategory === "AE" && taxRate === 0 ? pick("UST0_13B") : null;
    case "NICHT_STEUERBAR":
      return taxCategory === "O" && taxRate === 0 ? pick("UST0_NICHT_STEUERBAR") : null;
    case "KLEINUNTERNEHMER":
      return taxCategory === "E" && taxRate === 0 ? pick("UST0_KU") : null;
    default:
      return null;
  }
}
