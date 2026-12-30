import { z } from "zod";

export const LIST_SEARCH_MAX = 100;

/** Suchtext einer Listenseite (`?q=`). */
export const listSearchSchema = z.string().trim().max(LIST_SEARCH_MAX).optional();

/** Suchtext aus der Adresszeile: getrimmt, auf die Feldlaenge gekuerzt, "" = keine Suche. */
export function searchParam(raw: string | string[] | undefined): string {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return (v ?? "").trim().slice(0, LIST_SEARCH_MAX);
}
