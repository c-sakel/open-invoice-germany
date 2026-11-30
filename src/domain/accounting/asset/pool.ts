/**
 * GWG und Sammelposten (§ 6 Abs. 2, 2a EStG): Betragsgrenzen, Poolwahl je Wirtschaftsjahr, Fünftel-Auflösung und
 * Verteilung des Jahresbetrags auf die Güter nach größtem Rest. Rein, Geld Integer-Cent.
 */
import { mulDivRoundHalfUp } from "@/lib/money";
import {
  GWG_MAX_NET_CENTS,
  GWG_REGISTER_MIN_CENTS,
  POOL_MAX_NET_CENTS,
  POOL_MIN_EXCL_CENTS,
  POOL_YEARS,
} from "@/domain/accounting/constants";
import { AccountingError } from "@/domain/accounting/errors";
import type { AssetMethod } from "@/schemas/accounting-report";
import type { YearAmount } from "./schedule";

/** Grenzen je Methode (netto): GWG bis 800,00; Sammelposten über 250,00 bis 1.000,00; linear nur positive ganze Cent. */
export function assertMethodLimits(method: AssetMethod, costCents: number): void {
  if (!Number.isSafeInteger(costCents) || costCents < 1) throw new AccountingError("ASSET_LIMIT");
  if (method === "GWG" && costCents > GWG_MAX_NET_CENTS) throw new AccountingError("ASSET_LIMIT");
  if (method === "POOL" && (costCents <= POOL_MIN_EXCL_CENTS || costCents > POOL_MAX_NET_CENTS)) throw new AccountingError("ASSET_LIMIT");
}

/** GWG: voll im Anschaffungsjahr. */
export function gwgAmount(costCents: number): number {
  assertMethodLimits("GWG", costCents);
  return costCents;
}

export interface ElectionFact {
  /** Anschaffungs- bzw. Poolyear. */
  year: number;
  method: AssetMethod;
  costCents: number;
  cancelled?: boolean;
}

/**
 * Poolwahl je Wirtschaftsjahr einheitlich: Sammelposten im Jahr sperrt GWG über 250,00 im selben Jahr und umgekehrt.
 * GWG bis 250,00 bleibt in jedem Fall zulässig; stornierte Güter zählen nicht.
 */
export function assertPoolElection(year: number, method: AssetMethod, costCents: number, existing: readonly ElectionFact[]): void {
  const sameYear = existing.filter((e) => e.year === year && !e.cancelled);
  if (method === "POOL" && sameYear.some((e) => e.method === "GWG" && e.costCents > GWG_REGISTER_MIN_CENTS)) {
    throw new AccountingError("POOL_ELECTION_CONFLICT");
  }
  if (method === "GWG" && costCents > GWG_REGISTER_MIN_CENTS && sameYear.some((e) => e.method === "POOL")) {
    throw new AccountingError("POOL_ELECTION_CONFLICT");
  }
}

/** Sammelposten: Auflösung in fünf gleichen Teilen (kumuliert Half-Up, Σ = Pool), beginnend im Poolyear. */
export function poolSchedule(totalCents: number, poolYear: number): YearAmount[] {
  if (!Number.isSafeInteger(totalCents) || totalCents < 1) throw new RangeError(`Pool muss positiv sein: ${totalCents}`);
  const years: YearAmount[] = [];
  let before = 0;
  for (let k = 1; k <= POOL_YEARS; k++) {
    const upTo = mulDivRoundHalfUp(totalCents, k, POOL_YEARS);
    years.push({ year: poolYear + k - 1, amountCents: upTo - before });
    before = upTo;
  }
  return years;
}

export interface PoolAsset {
  number: number;
  costCents: number;
  /** Storniert: zählt nicht zum Pool. */
  cancelled?: boolean;
  /** Abgegangen: bleibt im Pool (§ 6 Abs. 2a S. 3 EStG). */
  disposed?: boolean;
}

const poolMembers = (assets: readonly PoolAsset[]): PoolAsset[] => assets.filter((a) => !a.cancelled);

/** Σ Anschaffungskosten des Pools (ohne stornierte Güter, abgegangene zählen weiter). */
export function poolTotalCents(assets: readonly PoolAsset[]): number {
  return poolMembers(assets).reduce((s, a) => s + a.costCents, 0);
}

/**
 * Verteilt den Jahresbetrag des Pools auf die Güter anteilig nach Anschaffungskosten; Reste gehen nach größtem Rest,
 * bei Gleichstand an die kleinere Anlagennummer. Ergebnis aufsteigend nach Anlagennummer, Σ = Jahresbetrag.
 */
export function distributePoolYear(amountCents: number, assets: readonly PoolAsset[]): { number: number; amountCents: number }[] {
  const members = poolMembers(assets).sort((a, b) => a.number - b.number);
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) throw new RangeError(`Jahresbetrag ungültig: ${amountCents}`);
  if (members.length === 0) {
    if (amountCents === 0) return [];
    throw new RangeError("Pool ohne Güter kann keinen Betrag verteilen");
  }
  const total = BigInt(poolTotalCents(members));
  const amount = BigInt(amountCents);
  const rows = members.map((m) => {
    const num = amount * BigInt(m.costCents);
    return { number: m.number, base: num / total, rest: num % total };
  });
  let left = Number(amount - rows.reduce((s, r) => s + r.base, BigInt(0)));
  const order = [...rows].sort((a, b) => (a.rest === b.rest ? a.number - b.number : a.rest > b.rest ? -1 : 1));
  const extra = new Set<number>();
  for (const r of order) {
    if (left <= 0) break;
    extra.add(r.number);
    left--;
  }
  return rows.map((r) => ({ number: r.number, amountCents: Number(r.base) + (extra.has(r.number) ? 1 : 0) }));
}
