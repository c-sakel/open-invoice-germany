/**
 * Rechenteil des Teilgutschrift-Formulars: Vorbelegung aus der Rechnung, Payload und Vorschau. Reine Funktionen;
 * gerechnet wird mit denselben Helfern wie in `createPartialCreditNote`.
 */
import { roundHalfUp } from "@/lib/money";
import { computeLineNet } from "@/lib/pricing/line";
import { cumulativeShare } from "@/lib/pricing/allocate";
import { planCredit, type CreditBasis, type CreditedState } from "@/lib/pricing/credit";
import { computeTaxBreakdown } from "@/lib/tax";
import { fromCents, fromMilli, fromPermille, fromPrice, priceFieldsOrZero, toCents, toMilli, toPermille, toPrice } from "./parse";

export interface CreditLineState {
  /** Position der Rechnung; fehlt bei einer frei ergaenzten Zeile. */
  sourceLineId?: string;
  description: string;
  quantity: string;
  unit: string;
  price: string;
  discountPercent: string;
  discountAmount: string;
  taxRate: number;
  taxCategory: string;
}

/** Rabatt und Aufschlag des ganzen Belegs; Festbetraege gelten fuer `lineNetCents`. */
export interface CreditAdjustments {
  lineNetCents: number;
  discountPermille: number;
  discountCents: number;
  chargePermille: number;
  chargeCents: number;
}

interface InvoiceItem {
  id: string;
  description: string;
  quantityMilli: number;
  unit: string;
  unitNetPriceCents: number;
  unitNetPriceMilliCents: number | null;
  discountPermille: number;
  discountCents: number;
  taxRate: number;
  taxCategory: string;
}

/** Vorbelegung: die ganze Position mit genauem Einzelpreis und ihren Rabatten. */
export function creditLineFromItem(l: InvoiceItem): CreditLineState {
  return {
    sourceLineId: l.id,
    description: l.description,
    quantity: fromMilli(l.quantityMilli),
    unit: l.unit,
    price: fromPrice(l),
    discountPercent: fromPermille(l.discountPermille),
    discountAmount: fromCents(l.discountCents),
    taxRate: l.taxRate,
    taxCategory: l.taxCategory,
  };
}

/** Neue Menge: der feste Rabatt der Position gilt fuer ihre ganze Menge und geht nur anteilig mit. */
export function withQuantity(line: CreditLineState, quantity: string, item: Pick<InvoiceItem, "quantityMilli" | "discountCents"> | undefined): CreditLineState {
  const milli = toMilli(quantity);
  if (!item || item.discountCents === 0 || item.quantityMilli <= 0 || milli === null) return { ...line, quantity };
  const share = roundHalfUp((item.discountCents * Math.min(Math.max(milli, 0), item.quantityMilli)) / item.quantityMilli);
  return { ...line, quantity, discountAmount: fromCents(share) };
}

/** Lesbar und im gueltigen Bereich? Ein leeres Rabattfeld heisst kein Rabatt. */
export function creditLineValid(l: CreditLineState): boolean {
  const permille = l.discountPercent.trim() === "" ? 0 : toPermille(l.discountPercent);
  const discount = l.discountAmount.trim() === "" ? 0 : toCents(l.discountAmount);
  const price = toPrice(l.price);
  return (toMilli(l.quantity) ?? 0) > 0 && price !== null && price.cents >= 0 && permille !== null && permille >= 0 && permille <= 1000 && discount !== null && discount >= 0;
}

export function creditLinePayload(l: CreditLineState) {
  return {
    sourceLineId: l.sourceLineId,
    description: l.description,
    quantityMilli: toMilli(l.quantity) ?? 0,
    unit: l.unit,
    ...priceFieldsOrZero(l.price),
    discountPermille: toPermille(l.discountPercent) ?? 0,
    discountCents: toCents(l.discountAmount) ?? 0,
    taxRate: l.taxRate,
    taxCategory: l.taxCategory,
  };
}

/**
 * Summen der Gutschrift einschliesslich Belegrabatt/-aufschlag; null, solange eine Eingabe nicht lesbar ist. Mit `rest`
 * wie beim Speichern gegen den noch offenen Rest gerechnet (Rundungscent, letzte Gutschrift).
 */
export function creditTotals(
  lines: readonly CreditLineState[],
  adj: CreditAdjustments,
  rest?: Pick<CreditBasis, "grossCents" | "roundingCents" | "rates"> & { credited: CreditedState },
): { netCents: number; taxCents: number; grossCents: number } | null {
  if (!lines.every(creditLineValid)) return null;
  try {
    const inputs = lines.map((l) => ({ ...creditLinePayload(l), taxRate: l.taxRate, taxCategory: l.taxCategory }));
    if (rest) {
      const plan = planCredit(inputs, { ...adj, ...rest }, rest.credited);
      return { netCents: plan.totals.netTotalCents, taxCents: plan.totals.taxTotalCents, grossCents: plan.amountCents };
    }
    const items = inputs.map((l) => ({ lineNetCents: computeLineNet(l).lineNetCents, taxRate: l.taxRate, taxCategory: l.taxCategory }));
    const net = items.reduce((sum, l) => sum + l.lineNetCents, 0);
    const totals = computeTaxBreakdown(items, {
      discountPermille: adj.discountPermille,
      discountCents: cumulativeShare(adj.discountCents, adj.lineNetCents, 0, net),
      chargePermille: adj.chargePermille,
      chargeCents: cumulativeShare(adj.chargeCents, adj.lineNetCents, 0, net),
    });
    return { netCents: totals.netTotalCents, taxCents: totals.taxTotalCents, grossCents: totals.grossTotalCents };
  } catch {
    return null; // z. B. Betrag ausserhalb des zulaessigen Bereichs; das Speichern meldet den Grund
  }
}
