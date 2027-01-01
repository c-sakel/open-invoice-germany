/**
 * OSS-Meldung je Quartal (rein): Umsätze je Land, Art und Steuersatz, Berichtigungen früherer Quartale getrennt je ursprünglichem
 * Zeitraum und Land.
 *
 * - Jeder Vorgang (Rechnung, Gutschrift, Storno, Skonto) gehört zum Quartal der Leistung der ursprünglichen Rechnung.
 * - Gemeldet wird er im ersten Quartal ab dort, dessen Meldung ihn noch aufnehmen kann: Belegdatum bis zur Frist, und wenn die
 *   Meldung schon als abgegeben markiert ist, bis dahin erfasst. Sonst ist er eine Berichtigung in der nächsten Meldung
 *   (§ 18j Abs. 4 UStG i. V. m. § 16 Abs. 1d UStG, Art. 369g Abs. 4 MwStSystRL).
 */
import { standardRateBasisPoints } from "./standard-rates";
import { OSS_KINDS, type OssKind } from "./classify";
import { ossDue, quarterIndex, quarterOfIndex, quarterRange, type OssQuarter } from "./quarters";

export interface OssEvent {
  /** Quartal der Leistung (ursprüngliche Rechnung). */
  period: OssQuarter;
  /** Datum des Belegs bzw. der Zahlung (`JJJJ-MM-TT`). */
  docDay: string;
  /** Zeitpunkt der Erfassung im Programm. */
  recordedAt: Date;
  countryCode: string;
  kind: OssKind;
  rateBasisPoints: number;
  netCents: number;
  taxCents: number;
}

export type OssRateType = "STANDARD" | "REDUCED";

export interface OssReportRow {
  countryCode: string;
  kind: OssKind;
  rateBasisPoints: number;
  rateType: OssRateType;
  netCents: number;
  taxCents: number;
}

export interface OssCorrection {
  year: number;
  quarter: number;
  countryCode: string;
  /** Bisher gemeldete Steuer des Zeitraums (einschließlich früherer Berichtigungen). */
  beforeTaxCents: number;
  /** Richtige Steuer nach der Berichtigung. */
  afterTaxCents: number;
  diffTaxCents: number;
}

export interface OssCountryBalance {
  countryCode: string;
  taxCents: number;
}

export interface OssFigures {
  rows: OssReportRow[];
  corrections: OssCorrection[];
  /** Saldo je Land: Steuer des Quartals und Berichtigungen. */
  balances: OssCountryBalance[];
  netCents: number;
  taxCents: number;
  correctionCents: number;
  /** Zu zahlen: Länder mit Guthaben werden nicht verrechnet, sie erstatten selbst. */
  payableCents: number;
}

/** Zeitpunkte, zu denen Meldungen als abgegeben markiert wurden (Schlüssel: `quarterIndex`). */
export type SubmittedAt = ReadonlyMap<number, Date>;

/** Quartal, in dessen Meldung ein Vorgang gehört. */
export function declaredQuarter(event: Pick<OssEvent, "period" | "docDay" | "recordedAt">, submitted: SubmittedAt): number {
  for (let i = quarterIndex(event.period); ; i++) {
    const at = submitted.get(i);
    if (event.docDay <= ossDue(quarterOfIndex(i)) && (at === undefined || event.recordedAt.getTime() <= at.getTime())) return i;
  }
}

/** Regelsatz des Landes zu Beginn oder am Ende des Quartals, sonst ermäßigt. */
function rateTypeOf(countryCode: string, rate: number, q: OssQuarter): OssRateType {
  const { from, to } = quarterRange(q);
  const standard = [standardRateBasisPoints(countryCode, from), standardRateBasisPoints(countryCode, new Date(to.getTime() - 1))];
  return standard.includes(rate) ? "STANDARD" : "REDUCED";
}

const text = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function ossFigures(events: readonly OssEvent[], submitted: SubmittedAt, target: OssQuarter): OssFigures {
  const t = quarterIndex(target);
  const rows = new Map<string, OssReportRow>();
  const before = new Map<string, number>();
  const change = new Map<string, { period: number; countryCode: string; taxCents: number }>();
  for (const e of events) {
    const period = quarterIndex(e.period);
    if (period > t) continue;
    const declared = declaredQuarter(e, submitted);
    if (declared > t) continue;
    if (period === t) {
      const key = `${e.countryCode}|${e.kind}|${e.rateBasisPoints}`;
      const row = rows.get(key) ?? { countryCode: e.countryCode, kind: e.kind, rateBasisPoints: e.rateBasisPoints, rateType: rateTypeOf(e.countryCode, e.rateBasisPoints, target), netCents: 0, taxCents: 0 };
      rows.set(key, { ...row, netCents: row.netCents + e.netCents, taxCents: row.taxCents + e.taxCents });
      continue;
    }
    const key = `${period}|${e.countryCode}`;
    if (declared < t) before.set(key, (before.get(key) ?? 0) + e.taxCents);
    else change.set(key, { period, countryCode: e.countryCode, taxCents: (change.get(key)?.taxCents ?? 0) + e.taxCents });
  }
  const list = [...rows.values()]
    .filter((r) => r.netCents !== 0 || r.taxCents !== 0)
    .sort((a, b) => text(a.countryCode, b.countryCode) || OSS_KINDS.indexOf(a.kind) - OSS_KINDS.indexOf(b.kind) || b.rateBasisPoints - a.rateBasisPoints);
  const corrections = [...change.entries()]
    .filter(([, c]) => c.taxCents !== 0)
    .sort(([, a], [, b]) => a.period - b.period || text(a.countryCode, b.countryCode))
    .map(([key, c]): OssCorrection => {
      const beforeTaxCents = before.get(key) ?? 0;
      return { ...quarterOfIndex(c.period), countryCode: c.countryCode, beforeTaxCents, afterTaxCents: beforeTaxCents + c.taxCents, diffTaxCents: c.taxCents };
    });
  const balance = new Map<string, number>();
  for (const r of list) balance.set(r.countryCode, (balance.get(r.countryCode) ?? 0) + r.taxCents);
  for (const c of corrections) balance.set(c.countryCode, (balance.get(c.countryCode) ?? 0) + c.diffTaxCents);
  const balances = [...balance.entries()].map(([countryCode, taxCents]) => ({ countryCode, taxCents })).sort((a, b) => text(a.countryCode, b.countryCode));
  return {
    rows: list,
    corrections,
    balances,
    netCents: list.reduce((s, r) => s + r.netCents, 0),
    taxCents: list.reduce((s, r) => s + r.taxCents, 0),
    correctionCents: corrections.reduce((s, c) => s + c.diffTaxCents, 0),
    payableCents: balances.reduce((s, b) => s + Math.max(0, b.taxCents), 0),
  };
}

/** Werte für den Vergleich mit der abgegebenen Meldung. */
export function ossCanonicalValues(f: OssFigures): Record<string, number> {
  const out: Record<string, number> = { Zahlbetrag: f.payableCents };
  for (const r of f.rows) {
    out[`${r.countryCode}|${r.kind}|${r.rateBasisPoints}|Netto`] = r.netCents;
    out[`${r.countryCode}|${r.kind}|${r.rateBasisPoints}|Steuer`] = r.taxCents;
  }
  for (const c of f.corrections) {
    out[`Berichtigung|${c.year}-Q${c.quarter}|${c.countryCode}|bisher`] = c.beforeTaxCents;
    out[`Berichtigung|${c.year}-Q${c.quarter}|${c.countryCode}|neu`] = c.afterTaxCents;
  }
  return out;
}
