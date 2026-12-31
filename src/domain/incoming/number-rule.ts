/**
 * Wann ein Beleg eine Belegnummer braucht. Rein, auch im Browser nutzbar.
 *
 * Quittung, Eigenbeleg und Sonstiges nie. Eine Rechnung bis 250 EUR brutto auch nicht: § 33 UStDV verlangt fuer
 * Kleinbetragsrechnungen keine fortlaufende Nummer. Eine Gutschrift immer, sie nennt sonst nichts Eindeutiges.
 */
import type { DocType } from "./doc-type";

/** Grenze der Kleinbetragsrechnung (§ 33 UStDV), brutto. */
export const SMALL_INVOICE_LIMIT_CENTS = 25_000;

export function numberRequired(docType: DocType | string, grossCents: number | null, currency: string | null): boolean {
  if (docType === "CREDIT_NOTE") return true;
  if (docType !== "INVOICE") return false;
  return grossCents === null || currency !== "EUR" || grossCents > SMALL_INVOICE_LIMIT_CENTS;
}
