/** Aufteilung einer Erstattung nach Steuersatz (rein). Nur was eindeutig ist; sonst `REFUND_UNCLEAR`. */
import { ZERO_TAX_SCHEMES } from "@/lib/tax";
import { netForGross } from "@/lib/shop/amounts";
import type { ShopOrderData, ShopRefundData } from "@/lib/shop/types";
import { partsOf, settledLines, type RatePart } from "./build";
import type { ShopTaxResult } from "./classify";
import { ShopStop } from "./context";

export function refundParts(o: ShopOrderData, r: ShopRefundData, tax: Pick<ShopTaxResult, "scheme" | "dropTax">): RatePart[] {
  if (r.flags.length > 0 || r.grossCents <= 0) throw new ShopStop("REFUND_UNCLEAR");
  const order = partsOf(settledLines(o, { dropTax: tax.dropTax }).lines);
  const rates = new Set(order.map((p) => p.taxRate));
  let parts: RatePart[];
  if (tax.dropTax) {
    // Ausfuhr ueber einen Marktplatz: Die Steuer des Ziellands war nie Umsatz.
    if (r.parts.length === 0) throw new ShopStop("REFUND_UNCLEAR");
    parts = [{ taxRate: 0, netCents: r.parts.reduce((s, p) => s + p.netCents, 0), taxCents: 0 }];
  } else if (r.grossCents === o.grossCents) parts = order;
  else if (r.parts.length > 0) {
    parts = r.parts.map((p) => {
      const gross = p.netCents + p.taxCents;
      const netCents = netForGross(gross, p.taxRate) ?? p.netCents;
      return { taxRate: p.taxRate, netCents, taxCents: gross - netCents };
    });
  } else if (rates.size === 1) {
    const taxRate = order[0]!.taxRate;
    const netCents = netForGross(r.grossCents, taxRate) ?? Math.round(r.grossCents / (1 + taxRate / 100));
    parts = [{ taxRate, netCents, taxCents: r.grossCents - netCents }];
  } else throw new ShopStop("REFUND_UNCLEAR");
  if (ZERO_TAX_SCHEMES.has(tax.scheme)) parts = [{ taxRate: 0, netCents: parts.reduce((s, p) => s + p.netCents + p.taxCents, 0), taxCents: 0 }];
  if (parts.some((p) => !rates.has(p.taxRate))) throw new ShopStop("REFUND_UNCLEAR");
  if (parts.reduce((s, p) => s + p.netCents + p.taxCents, 0) > order.reduce((s, p) => s + p.netCents + p.taxCents, 0)) throw new ShopStop("REFUND_TOO_HIGH");
  return parts.filter((p) => p.netCents !== 0);
}
