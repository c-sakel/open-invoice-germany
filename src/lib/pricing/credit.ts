/**
 * Teilgutschrift gegen den noch offenen Rest einer Rechnung. Jede Gutschrift rundet fuer sich (0,5 + 0,5 Stk. zu
 * 10,01 EUR ergeben 5,01 + 5,01, die Steuer je Beleg kommt dazu); ohne Abgleich fehlt am Ende ein Cent oder einer ist zu
 * viel. Hier gilt: je Steuersatz und in Summe nie mehr als berechnet, und die Gutschrift, die die Rechnung ausschoepft,
 * trifft den Rest genau. Rein (Browser-Vorschau und Domain rechnen gleich); alle Betraege positiv.
 */
import { computeTaxBreakdown, type TaxTotals } from "../tax";
import { cumulativeShare } from "./allocate";
import { computeLineNet, type LineInput } from "./line";

/** Was zu einer Rechnung bereits gutgeschrieben ist. */
export interface CreditedState {
  creditCount: number;
  /** Positionen, deren Betrag gerundet ist (`isRoundedLine`). */
  roundedLines: number;
  /** Zeilennetto vor Belegrabatt/-aufschlag. */
  lineNetCents: number;
  /** Zahlbetraege der Gutschriften (einschliesslich Rundungsbetrag). */
  amountCents: number;
  /** Netto je `rateKey`. */
  netByKey: Record<string, number>;
}

/** Betraege der Rechnung, auf die sich eine Gutschrift bezieht. */
export interface CreditBasis {
  lineNetCents: number;
  grossCents: number;
  roundingCents: number;
  rates: { taxCategory: string; taxRate: number; netCents: number }[];
  discountPermille: number;
  discountCents: number;
  chargePermille: number;
  chargeCents: number;
}

export interface CreditPlan {
  /** Festbetragsrabatt je Position, um den Rundungsueberhang erhoeht. */
  discountCents: number[];
  documentDiscountCents: number;
  documentChargeCents: number;
  totals: TaxTotals;
  /** Rundungsbetrag (BT-114) der Gutschrift mit ihrem Vorzeichen; nur bei der Gutschrift, die die Rechnung ausschoepft. */
  roundingCents: number;
  /** Zahlbetrag der Gutschrift. */
  amountCents: number;
  /** Vor dieser Gutschrift noch gutschreibbar (brutto). */
  restCents: number;
  /** Steuersatz dieser Gutschrift, der den berechneten Betrag uebersteigt, mit dem dort noch offenen Netto. */
  exceeded: { taxRate: number; restNetCents: number } | null;
}

export const rateKey = (r: { taxCategory: string; taxRate: number }): string => `${r.taxCategory}:${r.taxRate}`;

/** Betrag der Position ist gerundet: Bruchteile eines Cents aus Menge, Prozentrabatt oder anteiligem Festrabatt. */
export function isRoundedLine(l: LineInput): boolean {
  const milli = l.unitNetPriceMilliCents ?? l.unitNetPriceCents * 1000;
  if ((BigInt(l.quantityMilli) * BigInt(milli)) % BigInt(1_000_000) !== BigInt(0)) return true;
  return (l.discountCents ?? 0) !== 0 || (computeLineNet({ ...l, discountPermille: 0, discountCents: 0 }).lineNetCents * (l.discountPermille ?? 0)) % 1000 !== 0;
}

type Line = LineInput & { taxRate: number; taxCategory: string };

export function planCredit(input: readonly Line[], basis: CreditBasis, credited: CreditedState): CreditPlan {
  const lines = input.map((l) => ({ ...l, discountCents: l.discountCents ?? 0 }));
  const netOf = (l: Line): number => computeLineNet(l).lineNetCents;
  const lineTotal = (): number => lines.reduce((s, l) => s + netOf(l), 0);
  const documentCents = (cents: number): number => cumulativeShare(cents, basis.lineNetCents, credited.lineNetCents, lineTotal());
  const compute = (): TaxTotals =>
    computeTaxBreakdown(
      lines.map((l) => ({ lineNetCents: netOf(l), taxRate: l.taxRate, taxCategory: l.taxCategory })),
      { discountPermille: basis.discountPermille, discountCents: documentCents(basis.discountCents), chargePermille: basis.chargePermille, chargeCents: documentCents(basis.chargeCents) },
    );
  const netRest = (key: string): number => (basis.rates.find((r) => rateKey(r) === key)?.netCents ?? 0) - (credited.netByKey[key] ?? 0);
  /** Zieht Cent von der groessten Position ab (nur dieses Satzes, wenn angegeben). */
  const reduce = (cents: number, key?: string): boolean => {
    const own = lines.filter((l) => (key === undefined || rateKey(l) === key) && netOf(l) > 0);
    if (own.length === 0) return false;
    const largest = own.reduce((a, l) => (netOf(l) > netOf(a) ? l : a));
    largest.discountCents += Math.min(cents, netOf(largest));
    return true;
  };

  const payRest = basis.grossCents + basis.roundingCents - credited.amountCents;
  const grossRest = payRest <= 0 ? 0 : basis.grossCents - credited.amountCents;
  // Je gerundeter Position, Beleganpassung und Steuersumme hoechstens 1 Cent; mehr ist eine echte Ueberschreitung.
  const adjusted = basis.discountPermille + basis.discountCents + basis.chargePermille + basis.chargeCents > 0;
  const netTolerance = credited.roundedLines + lines.filter(isRoundedLine).length + (adjusted ? credited.creditCount + 1 : 0);
  const tolerance = netTolerance + (credited.creditCount + 1) * basis.rates.length;
  // Alle Positionen gutgeschrieben: was dann noch fehlt, ist nur Rundung.
  const allLines = credited.lineNetCents + lineTotal() + netTolerance >= basis.lineNetCents;
  let closes = false;
  let totals = compute();
  for (let guard = 0; guard < 4 * tolerance + 20; guard += 1) {
    const over = totals.breakdown.map((b) => ({ key: rateKey(b), cents: b.netCents - netRest(rateKey(b)) })).filter((o) => o.cents > 0).sort((x, y) => y.cents - x.cents)[0];
    if (over && over.cents > netTolerance) break;
    const grossOver = totals.grossTotalCents - grossRest;
    if (!over) {
      const netByKey = new Map(totals.breakdown.map((b) => [rateKey(b), b.netCents]));
      closes ||= allLines || grossOver >= 0 || basis.rates.every((r) => (netByKey.get(rateKey(r)) ?? 0) >= netRest(rateKey(r)));
      if (grossOver <= 0 || grossOver > tolerance) break;
    }
    if (!(over ? reduce(over.cents, over.key) : reduce(1))) break;
    totals = compute();
  }

  const exceeded = totals.breakdown.find((b) => b.netCents > 0 && b.netCents > netRest(rateKey(b)));
  const open = grossRest - totals.grossTotalCents;
  const settled = closes && !exceeded && totals.grossTotalCents > 0 && open >= 0 && open <= tolerance;
  return {
    discountCents: lines.map((l) => l.discountCents),
    documentDiscountCents: documentCents(basis.discountCents),
    documentChargeCents: documentCents(basis.chargeCents),
    totals,
    roundingCents: settled ? totals.grossTotalCents - payRest : 0,
    amountCents: settled ? payRest : totals.grossTotalCents,
    restCents: grossRest,
    exceeded: exceeded ? { taxRate: exceeded.taxRate, restNetCents: Math.max(0, netRest(rateKey(exceeded))) } : null,
  };
}
