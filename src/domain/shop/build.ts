/**
 * Betraege einer Bestellung so aufbereiten, dass Rechnung bzw. Einnahme genau den bezahlten Betrag ergibt (rein).
 *
 * Shops runden die Steuer je Zeile, eine Rechnung je Steuersatz. Massgeblich ist das Brutto je Satz: Daraus wird das Netto bestimmt,
 * der Unterschied von wenigen Cent geht in die groesste Zeile des Satzes. Bleibt ein Cent, den es rechnerisch nicht gibt, gleicht ihn
 * der Rundungsbetrag der Rechnung aus (`grossTargetCents`).
 */
import { milliCentsToCents, normalizeMilli } from "@/lib/money";
import { taxOf } from "@/lib/tax-rate";
import { netForGross } from "@/lib/shop/amounts";
import type { ShopLine, ShopOrderData } from "@/lib/shop/types";
import { allocateProportional } from "@/lib/pricing/allocate";
import { computeLineNet } from "@/lib/pricing/line";

export interface NetLine extends ShopLine {
  taxRate: number;
}

const byRate = (lines: readonly NetLine[]): Map<number, number[]> => {
  const m = new Map<number, number[]>();
  lines.forEach((l, i) => m.set(l.taxRate, [...(m.get(l.taxRate) ?? []), i]));
  return m;
};
const largest = (lines: readonly NetLine[], idx: readonly number[]): number => idx.reduce((a, b) => (Math.abs(lines[b]!.netCents) > Math.abs(lines[a]!.netCents) ? b : a), idx[0]!);

/** Zeilen mit ausgeglichenem Netto. `taxed` = false: ohne Steuer, das Brutto der Zeile ist ihr Netto. */
export function settledLines(o: Pick<ShopOrderData, "lines" | "grossCents">, opts: { dropTax?: boolean } = {}): { lines: NetLine[]; grossCents: number } {
  let lines: NetLine[] = o.lines.map((l) => ({ ...l, taxRate: l.taxRate ?? 0 }));
  if (opts.dropTax) {
    lines = lines.map((l) => ({ ...l, taxRate: 0, taxCents: 0 }));
    return { lines, grossCents: lines.reduce((s, l) => s + l.netCents, 0) };
  }
  if (lines.length === 0) return { lines, grossCents: o.grossCents };
  // Rundungsrest zwischen Zeilen und Bestellung: in die groesste Zeile.
  const rest = o.grossCents - lines.reduce((s, l) => s + l.netCents + l.taxCents, 0);
  const top = largest(lines, lines.map((_, i) => i));
  for (const [rate, idx] of byRate(lines)) {
    const gross = idx.reduce((s, i) => s + lines[i]!.netCents + lines[i]!.taxCents, 0) + (idx.includes(top) ? rest : 0);
    const net = netForGross(gross, rate) ?? Math.round(gross / (1 + rate / 100));
    const diff = net - idx.reduce((s, i) => s + lines[i]!.netCents, 0);
    const at = largest(lines, idx);
    lines = lines.map((l, i) => (i === at ? { ...l, netCents: l.netCents + diff } : l));
  }
  return { lines, grossCents: o.grossCents };
}

export interface RatePart {
  taxRate: number;
  netCents: number;
  taxCents: number;
}

/** Summen je Steuersatz, hoechster Satz zuerst; die Steuer ist gerechnet, das Brutto bleibt. */
export function partsOf(lines: readonly NetLine[]): RatePart[] {
  return [...byRate(lines)]
    .map(([taxRate, idx]) => {
      const netCents = idx.reduce((s, i) => s + lines[i]!.netCents, 0);
      return { taxRate, netCents, taxCents: taxOf(netCents, taxRate) };
    })
    .filter((p) => p.netCents !== 0)
    .sort((a, b) => b.taxRate - a.taxRate);
}

/**
 * Eine Rechnung kennt keine Zeile mit negativem Preis: Rabatte und Gutscheine gehen anteilig als Rabatt in die Zeilen desselben
 * Steuersatzes. `names` = ihre Bezeichnungen fuer den Hinweis auf der Rechnung.
 */
export function spreadDiscounts(lines: readonly NetLine[]): { lines: (NetLine & { discountCents: number })[]; names: string[] } {
  const discounts = lines.filter((l) => l.netCents < 0);
  const out = lines.filter((l) => l.netCents >= 0).map((l) => ({ ...l, discountCents: 0 }));
  for (const [rate, idx] of byRate(discounts)) {
    const total = -idx.reduce((s, i) => s + discounts[i]!.netCents, 0);
    const same = out.filter((l) => l.taxRate === rate);
    const shares = allocateProportional(total, same.map((l) => l.netCents));
    same.forEach((l, i) => (l.discountCents = shares[i] ?? 0));
  }
  return { lines: out, names: [...new Set(discounts.map((l) => l.title))] };
}

export interface PricedLine {
  quantityMilli: number;
  unitNetPriceCents: number;
  unitNetPriceMilliCents: number | null;
  /** Menge liess sich nicht genau aufteilen und steht im Text. */
  lump: boolean;
}

/** Einzelpreis zur Zeile; ergibt Menge mal Preis nicht genau den Betrag, wird es eine Position mit Menge 1. */
export function priceLine(l: Pick<ShopLine, "quantityMilli" | "netCents">): PricedLine {
  if (l.netCents > 0 && l.quantityMilli !== 1000) {
    const milli = Math.round((l.netCents * 1_000_000) / l.quantityMilli);
    const price = normalizeMilli(milli);
    const probe = { quantityMilli: l.quantityMilli, unitNetPriceCents: milliCentsToCents(milli), unitNetPriceMilliCents: price, discountPermille: 0, discountCents: 0 };
    if (computeLineNet(probe).lineNetCents === l.netCents) return { quantityMilli: l.quantityMilli, unitNetPriceCents: probe.unitNetPriceCents, unitNetPriceMilliCents: price, lump: false };
  }
  return { quantityMilli: 1000, unitNetPriceCents: l.netCents, unitNetPriceMilliCents: null, lump: l.quantityMilli !== 1000 };
}
