import { describe, it, expect } from "vitest";
import { isRoundedLine, planCredit, rateKey, type CreditBasis, type CreditedState } from "@/lib/pricing/credit";
import { computeLineNet } from "@/lib/pricing/line";
import { computeTaxBreakdown } from "@/lib/tax";

const none: CreditedState = { creditCount: 0, roundedLines: 0, lineNetCents: 0, amountCents: 0, netByKey: {} };
const line = (over: Record<string, unknown> = {}) => ({ quantityMilli: 1000, unitNetPriceCents: 1001, discountPermille: 0, discountCents: 0, taxRate: 19, taxCategory: "S", ...over });
type Line = ReturnType<typeof line>;

function basisOf(lines: Line[], adj: Partial<CreditBasis> = {}): CreditBasis {
  const adjustments = { discountPermille: 0, discountCents: 0, chargePermille: 0, chargeCents: 0, ...adj };
  const nets = lines.map((l) => ({ lineNetCents: computeLineNet(l).lineNetCents, taxRate: l.taxRate, taxCategory: l.taxCategory }));
  const totals = computeTaxBreakdown(nets, adjustments);
  return { roundingCents: 0, ...adjustments, lineNetCents: totals.lineTotalCents, grossCents: totals.grossTotalCents, rates: totals.breakdown };
}
/** Bucht die Gutschrift auf den Stand. */
function apply(state: CreditedState, lines: Line[], plan: ReturnType<typeof planCredit>): CreditedState {
  const netByKey = { ...state.netByKey };
  for (const b of plan.totals.breakdown) netByKey[rateKey(b)] = (netByKey[rateKey(b)] ?? 0) + b.netCents;
  const issued = lines.map((l, i) => ({ ...l, discountCents: plan.discountCents[i] }));
  return {
    creditCount: state.creditCount + 1,
    roundedLines: state.roundedLines + issued.filter(isRoundedLine).length,
    lineNetCents: state.lineNetCents + plan.totals.lineTotalCents,
    amountCents: state.amountCents + plan.amountCents,
    netByKey,
  };
}

describe("planCredit", () => {
  it("laesst eine einzelne Gutschrift unveraendert", () => {
    const plan = planCredit([line({ quantityMilli: 500 })], basisOf([line(), line()]), none);
    expect(plan).toMatchObject({ discountCents: [0], roundingCents: 0, amountCents: 596, exceeded: null });
  });

  it("zweite Haelfte zu 10,01 EUR: 1 Cent weniger, Summe genau", () => {
    const half = [line({ quantityMilli: 500 })];
    const basis = basisOf([line()]);
    const first = planCredit(half, basis, none);
    const second = planCredit(half, basis, apply(none, half, first));
    expect(second.discountCents).toEqual([1]);
    expect(first.amountCents + second.amountCents).toBe(basis.grossCents);
  });

  it("ein glatter Betrag ueber dem Rest ist keine Rundung", () => {
    const basis = basisOf([line({ unitNetPriceCents: 100_000 })]);
    const a = [line({ unitNetPriceCents: 90_000 })];
    const plan = planCredit([line({ unitNetPriceCents: 10_001 })], basis, apply(none, a, planCredit(a, basis, none)));
    expect(plan.exceeded).toEqual({ taxRate: 19, restNetCents: 10_000 });
  });

  it("Rundungsbetrag des Originals geht mit der letzten Gutschrift zurueck", () => {
    const basis = { ...basisOf([line(), line()]), roundingCents: -1 };
    const a = [line()];
    const first = planCredit(a, basis, none);
    const second = planCredit(a, basis, apply(none, a, first));
    expect(first.roundingCents).toBe(0);
    expect(first.amountCents + second.amountCents).toBe(basis.grossCents - 1);
  });

  it("beliebige Aufteilung: nie mehr als berechnet, vollstaendig gutgeschrieben genau der Rechnungsbetrag", () => {
    let seed = 20_861;
    const rnd = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * n);
    };
    for (let run = 0; run < 3000; run += 1) {
      const rates = [19, 7, 25.5];
      const lines = Array.from({ length: 1 + rnd(4) }, () => line({ quantityMilli: 1000 * (1 + rnd(9)), unitNetPriceCents: 1 + rnd(5000), discountPermille: rnd(3) === 0 ? rnd(300) : 0, taxRate: rates[rnd(3)] }));
      const basis = basisOf(lines, rnd(2) === 0 ? {} : { discountPermille: rnd(200), discountCents: rnd(5), chargeCents: rnd(300) });
      const open = lines.map((l) => l.quantityMilli);
      let state = none;
      for (let step = 0; open.some((q) => q > 0); step += 1) {
        const taken = lines.flatMap((l, i) => {
          const quantityMilli = step > 5 ? open[i] : Math.min(open[i], rnd(3) * 500 + (rnd(4) === 0 ? 333 : 0));
          open[i] -= quantityMilli;
          return quantityMilli > 0 ? [{ ...l, quantityMilli }] : [];
        });
        if (taken.length === 0) continue;
        const plan = planCredit(taken, basis, state);
        // Einzelne Cent-Positionen koennen durch vorheriges Aufrunden schon verbraucht sein.
        if (plan.totals.grossTotalCents === 0) continue;
        expect(plan.exceeded, `Lauf ${run}`).toBeNull();
        state = apply(state, taken, plan);
        expect(state.amountCents).toBeLessThanOrEqual(basis.grossCents);
        for (const r of basis.rates) expect(state.netByKey[rateKey(r)] ?? 0).toBeLessThanOrEqual(r.netCents);
      }
      expect(state.amountCents, `Lauf ${run}: ${JSON.stringify({ lines, basis })}`).toBe(basis.grossCents);
    }
  });
});
