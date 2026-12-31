/**
 * Zusammenfuehrung der Ausleseergebnisse eines Belegs (rein, ohne Datenbank). Je Quelle zaehlt die neueste
 * brauchbare Zeile (OK oder IMPLAUSIBLE mit Vorschlag; FAILED und EMPTY werden ignoriert). Je Feld gilt die
 * Rangfolge E-Rechnung > KI > PDF-Text > Texterkennung; ist ein Feld in der staerkeren Quelle leer, bleibt der Wert der naechsten.
 */
import type { ExtractionHintCode, ExtractionSuggestion } from "@/schemas/extraction";

export const EXTRACTION_ORIGINS = ["EINVOICE", "AI", "PDF_TEXT", "OCR"] as const;
export type ExtractionOrigin = (typeof EXTRACTION_ORIGINS)[number];

/** Rangfolge der Quellen, staerkste zuerst. */
export const ORIGIN_PRIORITY: readonly ExtractionOrigin[] = EXTRACTION_ORIGINS;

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
   * true, wenn die IBAN aus der KI oder der Texterkennung stammt: sie gilt als unbestaetigt (Zahlungsdatei und GiroCode bleiben gesperrt, bis der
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

export function isOrigin(s: string): s is ExtractionOrigin {
  return (EXTRACTION_ORIGINS as readonly string[]).includes(s);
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
  return { fields: fields as MergedFields, hints, plausible, ibanUnconfirmed: fields.iban?.origin === "AI" || fields.iban?.origin === "OCR" };
}

/**
 * Unvollstaendig im Sinne der automatischen KI-Auslesung: Lieferant, Datum oder Brutto fehlt. Werte aus der Texterkennung
 * zaehlen als fehlend: sie gelten nie als sicher, und wer die Automatik eingeschaltet hat, bekommt sie fuer Fotos weiterhin.
 */
export function isIncompleteSuggestion(m: MergedSuggestion): boolean {
  return [m.fields.supplierName, m.fields.issueDate, m.fields.grossCents].some((f) => f === undefined || f.origin === "OCR");
}
