/** Adresszeile und Texte der Seite "Umsätze und Ausgaben" (rein): unbekannte Werte fallen auf den Standard. */
import { BREAKDOWN_SORTS, type BreakdownBy, type BreakdownQuery } from "@/domain/reporting/breakdown";
import type { PeriodKind } from "@/domain/reporting/period";
import { isIsoDay } from "@/lib/iso-day";
import { one, type SearchParams } from "./open-items-ui";

export const BREAKDOWN_BASE = "/buchhaltung/umsaetze";

export const BY_PARAM: Readonly<Record<BreakdownBy, string>> = { customers: "kunden", products: "artikel", suppliers: "lieferanten", categories: "kategorien" };
export const BY_LABEL: Readonly<Record<BreakdownBy, string>> = { customers: "Umsatz je Kunde", products: "Umsatz je Artikel", suppliers: "Ausgaben je Lieferant", categories: "Ausgaben je Kategorie" };
export const PERIOD_PARAM: Readonly<Record<PeriodKind, string>> = { month: "monat", quarter: "quartal", year: "jahr", custom: "frei" };
export const PERIOD_LABEL: Readonly<Record<PeriodKind, string>> = { month: "Monat", quarter: "Quartal", year: "Jahr", custom: "Freier Zeitraum" };

export interface BreakdownParams extends Record<string, string | undefined> {
  nach?: string;
  zeitraum?: string;
  von?: string;
  bis?: string;
  q?: string;
  sort?: string;
}

const keyOf = <K extends string>(map: Readonly<Record<K, string>>, v: string): K | undefined => (Object.keys(map) as K[]).find((k) => map[k] === v);

export function readBreakdownParams(sp: SearchParams): { params: BreakdownParams; query: BreakdownQuery } {
  const by = keyOf(BY_PARAM, one(sp.nach)) ?? "customers";
  const period = keyOf(PERIOD_PARAM, one(sp.zeitraum)) ?? "year";
  const from = isIsoDay(one(sp.von)) ? one(sp.von) : undefined;
  const to = period === "custom" && isIsoDay(one(sp.bis)) ? one(sp.bis) : undefined;
  const q = one(sp.q).slice(0, 100) || undefined;
  const sort = BREAKDOWN_SORTS.find((s) => s === one(sp.sort));
  const offset = /^\d{1,6}$/.test(one(sp.offset)) ? Number(one(sp.offset)) : 0;
  return {
    params: { nach: by === "customers" ? undefined : BY_PARAM[by], zeitraum: period === "year" ? undefined : PERIOD_PARAM[period], von: from, bis: to, q, sort: sort === "amount" ? undefined : sort },
    query: { by, period, from, to, q, sort, offset },
  };
}

/** Veränderung in ganzen Prozent; ohne (positiven) Vorjahreswert null. */
export function changePercent(cents: number, previousCents: number): number | null {
  return previousCents <= 0 ? null : Math.round(((cents - previousCents) / previousCents) * 100);
}
