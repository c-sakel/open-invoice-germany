import { isTaxDoc, loadNumberSeries, NUMBERED_DOCS, type NumberSeriesView } from "../number-read";
import { plural } from "../dates";
import { DETAIL_MAX, type ControlDef, type ControlResult } from "../types";

/** Ergebnis aus den Nummernkreisen (rein). */
export function gapResult(series: readonly NumberSeriesView[]): ControlResult | null {
  const total = series.reduce((s, x) => s + x.total, 0);
  if (total === 0 && series.every((s) => s.gaps.length === 0)) return null;
  const missing = (list: readonly NumberSeriesView[]): number => list.reduce((s, x) => s + x.gaps.reduce((n, g) => n + g.count, 0), 0);
  const count = missing(series);
  const explained = series.reduce((s, x) => s + x.explained, 0);
  const note = explained > 0 ? ` ${plural(explained, "fehlende Nummer ist", "fehlende Nummern sind")} erklärt.` : "";
  if (count === 0) return { state: "OK", count: 0, text: `${plural(total, "Nummer", "Nummern")} geprüft, keine ungeklärte Lücke.${note}` };
  return {
    // Bei Rechnungen und Gutschriften ist eine ungeklaerte Luecke immer zu klaeren, bei anderen Papieren ein Hinweis.
    state: missing(series.filter((s) => isTaxDoc(s.docType))) > 0 ? "ACTION" : "HINT",
    count,
    text: `${count === 1 ? "1 Nummer fehlt" : `${count} Nummern fehlen`} ohne Erklärung.${note}`,
    details: series.flatMap((s) => s.gaps.map((g) => ({ text: `${NUMBERED_DOCS[s.docType]}: ${g.fromNumber}${g.count > 1 ? ` bis ${g.toNumber}` : ""}` }))).slice(0, DETAIL_MAX),
  };
}

export const numberGaps: ControlDef = {
  key: "NUMBER_GAPS",
  group: "NUMMERN",
  title: "Die Nummern deiner Rechnungen und Briefe laufen ohne Lücke",
  why: "Fehlt eine Nummer, fragt der Prüfer, ob eine Rechnung verschwunden ist. Eine Lücke ist nicht verboten, du musst sie aber erklären können. Deine Erklärung bleibt hier dauerhaft gespeichert.",
  rz: "GoBD Rz. 36 bis 44",
  href: "/einstellungen/pruefung/nummern",
  action: "Klären",
  run: async (ctx) => gapResult(await loadNumberSeries(ctx.orgId)),
};
