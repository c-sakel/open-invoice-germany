/**
 * Ausleseergebnis aus den Daten einer E-Rechnung. Die Datei ist massgeblich; es wird nichts geschaetzt.
 */
import { normalizeIban } from "@/lib/iban";
import type { ParsedIncomingInvoice } from "@/schemas/incoming";
import type { ExtractionSuggestion } from "@/schemas/extraction";
import { parseXmlAmountCents } from "../amount";
import { docTypeFromTypeCode } from "../doc-type";

const MAX_TAX_LINES = 5;

/** Steuersatz in Basispunkten aus der Textform ("19", "19.00"); null bei Unlesbarem. */
export function rateBasisPoints(rate: string | null): number | null {
  if (rate === null) return null;
  const { cents } = parseXmlAmountCents(rate);
  return cents !== null && cents >= 0 && cents <= 10_000 ? cents : null;
}

export function suggestionFromEInvoice(p: ParsedIncomingInvoice): ExtractionSuggestion {
  const taxes: ExtractionSuggestion["taxes"] = [];
  for (const t of p.taxes) {
    const bp = rateBasisPoints(t.rate);
    if (bp === null || t.basisCents === null || t.taxCents === null || taxes.length >= MAX_TAX_LINES) continue;
    taxes.push({ rateBasisPoints: bp, netCents: t.basisCents, taxCents: t.taxCents });
  }
  const ibanRaw = p.payment.means.find((m) => m.iban !== null)?.iban ?? null;
  return {
    supplierName: p.seller.name,
    supplierVatId: p.seller.vatId,
    number: p.number,
    issueDate: p.issueDate,
    dueDate: p.dueDate ?? p.payment.dueDate,
    currency: p.currency,
    grossCents: p.totals.grossCents,
    netCents: p.totals.netCents,
    taxCents: p.totals.taxCents,
    taxes,
    iban: ibanRaw === null ? null : normalizeIban(ibanRaw),
    docType: docTypeFromTypeCode(p.typeCode),
  };
}
