/**
 * Belegnummern, Muster, vorgestellte Zaehler und Erklaerungen einer Firma fuer die Luecken- und Doppelpruefung.
 * Nur lesend; ohne Entwuerfe ohne Nummer.
 */
import { dbInternal } from "@/lib/db";
import { berlinYear } from "@/lib/berlin-time";
import { defaultPattern } from "@/domain/numbering";
import { analyzeSeries, type GapExplanation, type Interval, type NumberCounter, type NumberPatternSpec, type SeriesResult } from "./number-series";

/** Nummernkreise der Belege in der Reihenfolge der Anzeige. */
export const NUMBERED_DOCS = {
  INVOICE: "Rechnungen",
  CREDIT_NOTE: "Gutschriften",
  DUNNING: "Mahnungen",
  ANGEBOT: "Angebote",
  AUFTRAGSBESTAETIGUNG: "Auftragsbestätigungen",
  PROFORMA: "Proforma-Rechnungen",
  DELIVERY_NOTE: "Lieferscheine",
} as const;
export type NumberedDoc = keyof typeof NUMBERED_DOCS;
export const NUMBERED_DOC_KEYS = Object.keys(NUMBERED_DOCS) as NumberedDoc[];

/** Rechnungen und Gutschriften brauchen eine einmalige, fortlaufende Nummer (§ 14 UStG). */
export const isTaxDoc = (d: NumberedDoc): boolean => d === "INVOICE" || d === "CREDIT_NOTE";

export interface NumberSeriesView extends SeriesResult {
  docType: NumberedDoc;
  total: number;
}

const RANGE_LOG = "NUMBER_RANGE:";

interface LoggedRange {
  pattern?: unknown;
  prefix?: unknown;
  yearlyReset?: unknown;
  currentValue?: unknown;
}

const asRange = (v: unknown): LoggedRange | null => (typeof v === "object" && v !== null ? (v as LoggedRange) : null);

/** Muster und vorgestellte Zaehler aus dem Protokoll der Einstellungen. */
export function readRangeLog(rows: readonly { at: Date; diffJson: string }[]): { patterns: NumberPatternSpec[]; jumps: (Interval & { year: number })[] } {
  const patterns: NumberPatternSpec[] = [];
  const jumps: (Interval & { year: number })[] = [];
  for (const r of rows) {
    let diff: { before?: unknown; after?: unknown };
    try {
      diff = JSON.parse(r.diffJson) as typeof diff;
    } catch {
      continue;
    }
    const [before, after] = [asRange(diff?.before), asRange(diff?.after)];
    for (const x of [before, after]) {
      if (typeof x?.pattern === "string" && typeof x.prefix === "string") patterns.push({ pattern: x.pattern, prefix: x.prefix, yearly: x.yearlyReset === true });
    }
    const from = (typeof before?.currentValue === "number" ? before.currentValue : 0) + 1;
    if (typeof after?.currentValue === "number" && after.currentValue >= from) jumps.push({ from, to: after.currentValue, year: after.yearlyReset === true ? berlinYear(r.at) : 0 });
  }
  return { patterns, jumps };
}

async function numbersOf(orgId: string): Promise<Record<NumberedDoc, string[]>> {
  const out: Record<NumberedDoc, string[]> = { INVOICE: [], CREDIT_NOTE: [], DUNNING: [], ANGEBOT: [], AUFTRAGSBESTAETIGUNG: [], PROFORMA: [], DELIVERY_NOTE: [] };
  const [invoices, dunnings, quotes, notes] = await Promise.all([
    dbInternal.invoice.findMany({ where: { orgId, number: { not: null } }, select: { number: true, type: true } }),
    dbInternal.dunning.findMany({ where: { invoice: { orgId }, number: { not: null } }, select: { number: true } }),
    dbInternal.quote.findMany({ where: { orgId, number: { not: null } }, select: { number: true, kind: true } }),
    dbInternal.deliveryNote.findMany({ where: { orgId, number: { not: null } }, select: { number: true } }),
  ]);
  for (const i of invoices) if (i.number) out[i.type === "CREDIT_NOTE" ? "CREDIT_NOTE" : "INVOICE"].push(i.number);
  for (const d of dunnings) if (d.number) out.DUNNING.push(d.number);
  for (const q of quotes) if (q.number && (q.kind === "ANGEBOT" || q.kind === "AUFTRAGSBESTAETIGUNG" || q.kind === "PROFORMA")) out[q.kind].push(q.number);
  for (const n of notes) if (n.number) out.DELIVERY_NOTE.push(n.number);
  return out;
}

export async function loadNumberSeries(orgId: string): Promise<NumberSeriesView[]> {
  const [numbers, ranges, logs, explanations] = await Promise.all([
    numbersOf(orgId),
    dbInternal.numberRange.findMany({ where: { orgId, docType: { in: NUMBERED_DOC_KEYS } }, select: { docType: true, pattern: true, prefix: true, seqPadding: true, year: true, currentValue: true, isActive: true } }),
    dbInternal.changeLog.findMany({ where: { orgId, entity: "SETTINGS", entityId: { in: NUMBERED_DOC_KEYS.map((d) => `${RANGE_LOG}${d}`) } }, orderBy: { id: "asc" }, select: { entityId: true, at: true, diffJson: true } }),
    dbInternal.numberGapExplanation.findMany({ where: { orgId }, select: { docType: true, seriesKey: true, fromSeq: true, toSeq: true } }),
  ]);
  return NUMBERED_DOC_KEYS.map((docType) => {
    const counters: NumberCounter[] = ranges
      .filter((r) => r.docType === docType)
      .map((r) => ({ pattern: r.pattern, prefix: r.prefix, yearly: r.year !== 0, year: r.year, currentValue: r.currentValue, seqPadding: r.seqPadding, active: r.isActive }));
    const log = readRangeLog(logs.filter((l) => l.entityId === `${RANGE_LOG}${docType}`));
    const standard = defaultPattern(docType);
    const own: GapExplanation[] = explanations.filter((e) => e.docType === docType).map((e) => ({ seriesKey: e.seriesKey, from: e.fromSeq, to: e.toSeq }));
    const result = analyzeSeries({
      numbers: numbers[docType],
      counters,
      patterns: [...log.patterns, { pattern: standard.pattern, prefix: standard.prefix, yearly: standard.yearlyReset }],
      jumps: log.jumps,
      explanations: own,
    });
    return { docType, total: numbers[docType].length, ...result };
  });
}
