import { isTaxDoc, loadNumberSeries, NUMBERED_DOCS, type NumberSeriesView } from "../number-read";
import { plural } from "../dates";
import { DETAIL_MAX, type ControlDef, type ControlResult } from "../types";

export function duplicateResult(series: readonly NumberSeriesView[]): ControlResult | null {
  const total = series.reduce((s, x) => s + x.total, 0);
  if (total === 0) return null;
  const count = series.reduce((s, x) => s + x.duplicates.length, 0);
  if (count === 0) return { state: "OK", count: 0, text: `${plural(total, "Nummer", "Nummern")} geprüft, keine doppelt.` };
  return {
    state: series.some((s) => isTaxDoc(s.docType) && s.duplicates.length > 0) ? "ACTION" : "HINT",
    count,
    text: `${plural(count, "Nummer ist", "Nummern sind")} mehrfach vergeben.`,
    details: series.flatMap((s) => s.duplicates.map((d) => ({ text: `${NUMBERED_DOCS[s.docType]}: ${d.number} (${d.times} Mal)` }))).slice(0, DETAIL_MAX),
  };
}

export const numberDuplicates: ControlDef = {
  key: "NUMBER_DUPLICATES",
  group: "NUMMERN",
  title: "Keine Nummer ist doppelt vergeben",
  why: "Jede Rechnungsnummer darf es nur einmal geben. Sonst lässt sich nicht sicher sagen, welche Rechnung gemeint ist.",
  rz: "GoBD Rz. 36 bis 44, § 14 Abs. 4 Nr. 4 UStG",
  href: "/einstellungen/pruefung/nummern",
  action: "Ansehen",
  run: async (ctx) => duplicateResult(await loadNumberSeries(ctx.orgId)),
};
