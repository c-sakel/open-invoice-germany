/** Adresszeile der Seite "Offene Posten" (rein): deutsche Parameter, unbekannte Werte fallen auf den Standard. */
import { OPEN_SORTS, type OpenItemsQuery } from "@/domain/reporting/open-items";
import { isIsoDay } from "@/lib/iso-day";

export const OPEN_BASE = "/buchhaltung/offene-posten";
export type SearchParams = Record<string, string | string[] | undefined>;

export const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? "") : (v ?? "")).trim();

export interface OpenParams {
  wer?: string;
  stichtag?: string;
  q?: string;
  sort?: string;
}

export function readOpenParams(sp: SearchParams): { params: OpenParams; query: OpenItemsQuery; print: boolean } {
  const wer = one(sp.wer) === "lieferanten" ? "lieferanten" : undefined;
  const stichtag = isIsoDay(one(sp.stichtag)) ? one(sp.stichtag) : undefined;
  const q = one(sp.q).slice(0, 100) || undefined;
  const sort = OPEN_SORTS.find((s) => s === one(sp.sort));
  const offset = /^\d{1,6}$/.test(one(sp.offset)) ? Number(one(sp.offset)) : 0;
  return {
    params: { wer, stichtag, q, sort: sort === "amount" ? undefined : sort },
    query: { side: wer ? "PAYABLE" : "RECEIVABLE", asOf: stichtag, q, sort, offset },
    print: one(sp.druck) === "1",
  };
}

/** Eingabefelder der Filterzeilen. `inputCls` aus den Formularen gibt es nur im Browser, diese Seiten entstehen am Server. */
export const filterInputCls = "rounded-md border border-rule-strong bg-sheet px-3 py-2 text-sm focus:border-pen";
