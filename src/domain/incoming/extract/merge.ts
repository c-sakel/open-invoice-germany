/**
 * Zusammenfuehrung der Ausleseergebnisse eines Belegs (rein, ohne Datenbank). Je Quelle zaehlt die neueste
 * brauchbare Zeile (OK oder IMPLAUSIBLE mit Vorschlag; FAILED und EMPTY werden ignoriert). Je Feld gilt die
 * Rangfolge E-Rechnung > KI > PDF-Text; ist ein Feld in der staerkeren Quelle leer, bleibt der Wert der naechsten.
 */
import type { ExtractionHintCode, ExtractionSuggestion } from "@/schemas/extraction";

export type ExtractionOrigin = "EINVOICE" | "AI" | "PDF_TEXT";

/** Rangfolge der Quellen, staerkste zuerst. */
export const ORIGIN_PRIORITY: readonly ExtractionOrigin[] = ["EINVOICE", "AI", "PDF_TEXT"];

export interface MergeRow {
  id: string;
  source: string;
  status: string;
  suggestion: ExtractionSuggestion | null;
  hints: ExtractionHintCode[];
  createdAt: Date;
}

type NonNull<T> = Exclude<T, null>;

export type MergedFields = {
  [K in keyof ExtractionSuggestion]?: { value: NonNull<ExtractionSuggestion[K]>; origin: ExtractionOrigin; extractionId: string };
};

export interface MergedSuggestion {
  fields: MergedFields;
  hints: ExtractionHintCode[];
  /** false, wenn eine beteiligte Zeile unplausibel ist oder die zusammengesetzten Summen nicht aufgehen. */
  plausible: boolean;
  /**
   * true, wenn die IBAN aus der KI stammt: sie gilt als unbestaetigt (Zahlungsdatei und GiroCode bleiben gesperrt, bis der
   * Bediener sie in der Maske bestaetigt, `ibanConfirmed`). Ohne IBAN false.
   */
  ibanUnconfirmed: boolean;
}

const FIELDS: readonly (keyof ExtractionSuggestion)[] = [
  "supplierName",
  "supplierVatId",
  "number",
  "issueDate",
  "dueDate",
  "currency",
  "grossCents",
  "netCents",
  "taxCents",
  "taxes",
  "iban",
  "docType",
];

function isOrigin(s: string): s is ExtractionOrigin {
  return s === "EINVOICE" || s === "AI" || s === "PDF_TEXT";
}

function usable(r: MergeRow): boolean {
  return (r.status === "OK" || r.status === "IMPLAUSIBLE") && r.suggestion !== null && isOrigin(r.source);
}

/** Leere Steuerzeilen zaehlen wie ein fehlender Wert. */
function present<K extends keyof ExtractionSuggestion>(s: ExtractionSuggestion, k: K): ExtractionSuggestion[K] | null {
  const v = s[k];
  if (v === null) return null;
  if (Array.isArray(v) && v.length === 0) return null;
  return v;
}

function newer(a: MergeRow, b: MergeRow): boolean {
  const d = a.createdAt.getTime() - b.createdAt.getTime();
  return d > 0 || (d === 0 && a.id > b.id);
}

export function mergeSuggestions(rows: readonly MergeRow[]): MergedSuggestion {
  const newest = new Map<ExtractionOrigin, MergeRow>();
  for (const r of rows) {
    if (!usable(r) || !isOrigin(r.source)) continue;
    const cur = newest.get(r.source);
    if (cur === undefined || newer(r, cur)) newest.set(r.source, r);
  }
  const ordered = ORIGIN_PRIORITY.flatMap((o) => {
    const r = newest.get(o);
    return r === undefined ? [] : [{ origin: o, row: r }];
  });

  const fields: Record<string, { value: unknown; origin: ExtractionOrigin; extractionId: string }> = {};
  const contributing = new Set<string>();
  for (const f of FIELDS) {
    for (const { origin, row } of ordered) {
      if (row.suggestion === null) continue;
      const v = present(row.suggestion, f);
      if (v === null) continue;
      fields[f] = { value: v, origin, extractionId: row.id };
      contributing.add(row.id);
      break;
    }
  }

  const hints: ExtractionHintCode[] = [];
  for (const { row } of ordered) for (const h of row.hints) if (!hints.includes(h)) hints.push(h);

  let plausible = ordered.every(({ row }) => !contributing.has(row.id) || row.status === "OK");
  const net = fields.netCents?.value;
  const tax = fields.taxCents?.value;
  const gross = fields.grossCents?.value;
  if (typeof net === "number" && typeof tax === "number" && typeof gross === "number" && Math.abs(net + tax - gross) > 1) {
    plausible = false;
    if (!hints.includes("SUM_MISMATCH")) hints.push("SUM_MISMATCH");
  }
  return { fields: fields as MergedFields, hints, plausible, ibanUnconfirmed: fields.iban?.origin === "AI" };
}

/** Unvollstaendig im Sinne der automatischen KI-Auslesung: Lieferant, Datum oder Brutto fehlt. */
export function isIncompleteSuggestion(m: MergedSuggestion): boolean {
  return m.fields.supplierName === undefined || m.fields.issueDate === undefined || m.fields.grossCents === undefined;
}
