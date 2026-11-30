/**
 * Kumulierte Zahlungsverteilung der EÜR (rein, Plan 24d D2 c).
 *
 * Eine ausgeglichene Buchung S hat eine Basis (Beträge je aufgelöstem Zielschlüssel, normiert auf die Richtung des offenen
 * Postens) und den OP-Betrag T = Σ Basis. Zahlungen auf S werden in ihrer Reihenfolge kumuliert: Stand(P) =
 * Basis × P/T mit Restverteilung nach größtem Rest (Gleichstand: kleinerer Index), Zahlung j erhält
 * Stand(P_j) − Stand(P_{j−1}). Bei P = T ist der Stand exakt die Basis; die Stückelung ändert die Summe nie.
 * Negative Zahlungen (Gegenbuchung, Erstattung) mindern den Stand. Der kumulierte Stand wird auf [0, T] begrenzt;
 * der Teil einer Zahlung, der darüber hinausgeht (P > T, bzw. P < 0), ist Überschuss (`overpaid`, Klärposten OVERPAID).
 *
 * Rechenweg: `allocateProportional` (Normalfall, alle Gewichte ≥ 0, Produkte im sicheren Ganzzahlbereich); sonst
 * (Abzüge mit negativem Gewicht oder Produkte über 2^53) exakt per BigInt mit derselben Regel.
 */
import { allocateProportional } from "@/lib/pricing/allocate";

export interface CumulativeStep {
  /** Anteil dieser Zahlung je Basisschlüssel (gleiche Reihenfolge wie die Gewichte). */
  shares: number[];
  /** Teil der Zahlung außerhalb von [0, T] (Überzahlung bzw. Rückzahlung einer Überzahlung). */
  overpaid: number;
}

function assertCents(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`EÜR-Verteilung: ${what} ist kein ganzer Centbetrag`);
}

/**
 * Exakte Summe ganzer Cent. Läuft als number, solange jede Zwischensumme sicher ist; sonst über BigInt. Ein Ergebnis
 * außerhalb des sicheren Ganzzahlbereichs wird abgelehnt (RangeError).
 */
export function sumCents(values: readonly number[]): number {
  let acc = 0;
  let big: bigint | null = null;
  for (const v of values) {
    assertCents(v, "Summand");
    if (big !== null) {
      big += BigInt(v);
      continue;
    }
    const next = acc + v;
    if (Number.isSafeInteger(next)) acc = next;
    else big = BigInt(acc) + BigInt(v);
  }
  if (big === null) return acc;
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (big > max || big < -max) throw new RangeError("EÜR-Summe außerhalb des sicheren Ganzzahlbereichs");
  return Number(big);
}

/** Größter Rest über BigInt, auch für negative Gewichte: Abrunden Richtung −∞, Rest an die größten Bruchteile. */
function largestRemainderBig(weights: readonly number[], total: number, paid: number): number[] {
  const zero = BigInt(0);
  const one = BigInt(1);
  const t = BigInt(total);
  const p = BigInt(paid);
  const floors: bigint[] = [];
  const fracs: bigint[] = [];
  for (const w of weights) {
    const num = BigInt(w) * p;
    let q = num / t;
    let r = num - q * t;
    if (r < zero) {
      q -= one;
      r += t;
    }
    floors.push(q);
    fracs.push(r);
  }
  let rest = p - floors.reduce((a, b) => a + b, zero);
  const order = weights.map((_, i) => i).sort((a, b) => (fracs[b] > fracs[a] ? 1 : fracs[b] < fracs[a] ? -1 : a - b));
  for (let k = 0; rest > zero; k++, rest -= one) floors[order[k]] += one;
  return floors.map((f) => {
    const n = Number(f);
    if (!Number.isSafeInteger(n)) throw new RangeError("EÜR-Verteilung außerhalb des sicheren Ganzzahlbereichs");
    return n;
  });
}

/**
 * Stand(P) je Basisschlüssel für 0 ≤ P ≤ T; verlangt Σ weights = T (sonst RangeError: Basis passt nicht zum offenen Posten).
 */
export function standAt(weights: readonly number[], total: number, paid: number): number[] {
  assertCents(total, "T");
  assertCents(paid, "P");
  weights.forEach((w) => assertCents(w, "Basis"));
  if (total < 0 || paid < 0 || paid > total) throw new RangeError("EÜR-Verteilung: P liegt außerhalb von [0, T]");
  if (sumCents(weights) !== total) throw new RangeError("EÜR-Verteilung: Basis passt nicht zum offenen Posten");
  if (paid === 0) return weights.map(() => 0);
  if (paid === total) return [...weights];
  const maxWeight = weights.reduce((m, w) => Math.max(m, Math.abs(w)), 0);
  if (weights.every((w) => w >= 0) && Number.isSafeInteger(maxWeight * paid)) {
    const fast = allocateProportional(paid, weights);
    if (sumCents(fast) === paid) return fast;
  }
  return largestRemainderBig(weights, total, paid);
}

/**
 * Verteilt eine Zahlungsfolge (normiert: + mindert den offenen Posten) kumuliert auf die Basis. Je Zahlung gilt
 * Σ shares + overpaid = Zahlung (exakt).
 */
export function distributeCumulative(weights: readonly number[], total: number, payments: readonly number[]): CumulativeStep[] {
  payments.forEach((p) => assertCents(p, "Zahlung"));
  let paid = 0;
  let prev = standAt(weights, total, 0);
  const steps: CumulativeStep[] = [];
  for (const p of payments) {
    paid = sumCents([paid, p]);
    const clamped = Math.min(Math.max(paid, 0), total);
    const stand = standAt(weights, total, clamped);
    const shares = stand.map((s, k) => s - prev[k]);
    steps.push({ shares, overpaid: p - sumCents(shares) });
    prev = stand;
  }
  return steps;
}
