/**
 * GWG und Sammelposten (§ 6 Abs. 2, 2a EStG): Betragsgrenzen, Poolwahl je Wirtschaftsjahr, Fünftel-Auflösung und
 * je Gut kumulierte Fünftel (Pool = Σ Güter). Rein, Geld Integer-Cent.
 */
import { mulDivRoundHalfUp } from "@/lib/money";
import {
  MAX_JOURNAL_CENTS,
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
  if (!Number.isSafeInteger(costCents) || costCents < 1 || costCents > MAX_JOURNAL_CENTS) throw new AccountingError("ASSET_LIMIT");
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

/** Gut, das im Jahr der Poolwahl in den Sammelposten gehört: GWG über 250,00 bzw. linear über 250,00 bis 1.000,00. */
function poolBound(method: AssetMethod, costCents: number): boolean {
  if (method === "GWG") return costCents > GWG_REGISTER_MIN_CENTS;
  if (method === "LINEAR") return costCents > POOL_MIN_EXCL_CENTS && costCents <= POOL_MAX_NET_CENTS;
  return false;
}

/**
 * Poolwahl je Wirtschaftsjahr einheitlich (§ 6 Abs. 2a S. 5 EStG: für alle Güter des Jahres über 250,00 bis 1.000,00):
 * Sammelposten im Jahr sperrt GWG über 250,00 und lineare AfA über 250,00 bis 1.000,00 im selben Jahr und umgekehrt.
 * GWG bis 250,00 und lineare AfA bis 250,00 oder über 1.000,00 bleiben in jedem Fall zulässig; stornierte Güter zählen
 * nicht. Altbestand gehört nicht in die Wahl (der Aufrufer prüft ihn nicht und gibt ihn nicht mit).
 */
export function assertPoolElection(year: number, method: AssetMethod, costCents: number, existing: readonly ElectionFact[]): void {
  const sameYear = existing.filter((e) => e.year === year && !e.cancelled);
  if (method === "POOL" && sameYear.some((e) => poolBound(e.method, e.costCents))) {
    throw new AccountingError("POOL_ELECTION_CONFLICT");
  }
  if (poolBound(method, costCents) && sameYear.some((e) => e.method === "POOL")) {
    throw new AccountingError("POOL_ELECTION_CONFLICT");
  }
}

/** Sammelposten je Gut: fünf Teile, kumuliert Half-Up je Gut (Σ = AK des Guts), beginnend im Poolyear. */
export function poolAssetSchedule(costCents: number, poolYear: number): YearAmount[] {
  if (!Number.isSafeInteger(costCents) || costCents < 1 || costCents > MAX_JOURNAL_CENTS) throw new RangeError(`Anschaffungskosten ungültig: ${costCents}`);
  const years: YearAmount[] = [];
  let before = 0;
  for (let k = 1; k <= POOL_YEARS; k++) {
    const upTo = mulDivRoundHalfUp(costCents, k, POOL_YEARS);
    years.push({ year: poolYear + k - 1, amountCents: upTo - before });
    before = upTo;
  }
  return years;
}

export interface PoolAsset {
  number: number;
  costCents: number;
  /** Storniert von Anfang an: zählt nicht zum Pool. */
  cancelled?: boolean;
  /** Storniert ab diesem Jahr: die Jahre ab hier entfallen für das Gut, ohne Umverteilung auf andere. */
  cancelledFromYear?: number;
  /** Abgegangen: bleibt im Pool (§ 6 Abs. 2a S. 3 EStG). */
  disposed?: boolean;
}

/** Je Gut der Fünftel-Plan (aufsteigend nach Anlagennummer); stornierte Güter fehlen bzw. verlieren die Jahre ab Storno. */
export function poolAssetSchedules(assets: readonly PoolAsset[], poolYear: number): { number: number; years: YearAmount[] }[] {
  return assets
    .filter((a) => !a.cancelled)
    .sort((a, b) => a.number - b.number)
    .map((a) => ({
      number: a.number,
      years: poolAssetSchedule(a.costCents, poolYear).filter((y) => a.cancelledFromYear === undefined || y.year < a.cancelledFromYear),
    }));
}

/** Pool-Jahresbeträge = Σ der Güter je Jahr (Σ über alle Jahre = Σ AK der Güter). */
export function poolSchedule(assets: readonly PoolAsset[], poolYear: number): YearAmount[] {
  const years: YearAmount[] = Array.from({ length: POOL_YEARS }, (_, k) => ({ year: poolYear + k, amountCents: 0 }));
  for (const g of poolAssetSchedules(assets, poolYear)) {
    g.years.forEach((y) => {
      const row = years[y.year - poolYear];
      if (row) row.amountCents += y.amountCents;
    });
  }
  return years;
}
