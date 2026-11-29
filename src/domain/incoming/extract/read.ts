/** Lesen der Ausleseergebnisse eines Belegs: Zeilen (ohne Rohdaten) und Zusammenfuehrung. */
import { dbInternal } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { extractionHintCodeSchema, extractionSuggestionSchema, type ExtractionHintCode, type ExtractionSuggestion } from "@/schemas/extraction";
import { mergeSuggestions, type MergedSuggestion } from "./merge";

export { getExtractionStatus } from "@/domain/extraction/status";

const NOT_FOUND = "Eingangsrechnung nicht gefunden.";
/** Hoechstens so viele (neueste) Zeilen je Beleg werden gelesen. */
const MAX_ROWS = 100;

export interface IncomingExtractionRow {
  id: string;
  source: "EINVOICE" | "PDF_TEXT" | "AI";
  status: "OK" | "EMPTY" | "IMPLAUSIBLE" | "FAILED";
  reason: string | null;
  suggestion: ExtractionSuggestion | null;
  hints: ExtractionHintCode[];
  model: string | null;
  endpointHost: string | null;
  pages: number;
  bytesSent: number;
  durationMs: number;
  trigger: string;
  createdBy: string;
  createdAt: Date;
}

function parseSuggestion(json: string | null): ExtractionSuggestion | null {
  if (json === null) return null;
  try {
    const r = extractionSuggestionSchema.safeParse(JSON.parse(json));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

function parseHints(json: string): ExtractionHintCode[] {
  try {
    const v: unknown = JSON.parse(json);
    if (!Array.isArray(v)) return [];
    return v.flatMap((h) => {
      const r = extractionHintCodeSchema.safeParse(h);
      return r.success ? [r.data] : [];
    });
  } catch {
    return [];
  }
}

function asSource(s: string): IncomingExtractionRow["source"] | null {
  return s === "EINVOICE" || s === "PDF_TEXT" || s === "AI" ? s : null;
}

function asStatus(s: string): IncomingExtractionRow["status"] {
  return s === "OK" || s === "EMPTY" || s === "IMPLAUSIBLE" ? s : "FAILED";
}

/** Zeilen eines Belegs, neueste zuerst. Der Beleg muss zur Firma gehoeren (sonst NotFoundError). */
export async function loadIncomingExtractions(orgId: string, id: string): Promise<IncomingExtractionRow[]> {
  const rows = await dbInternal.incomingExtraction.findMany({
    where: { orgId, incomingInvoiceId: id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MAX_ROWS,
    select: {
      id: true,
      source: true,
      status: true,
      reason: true,
      suggestionJson: true,
      hintsJson: true,
      model: true,
      endpointHost: true,
      pages: true,
      bytesSent: true,
      durationMs: true,
      trigger: true,
      createdBy: true,
      createdAt: true,
    },
  });
  return rows.flatMap((r) => {
    const source = asSource(r.source);
    if (source === null) return [];
    return [
      {
        id: r.id,
        source,
        status: asStatus(r.status),
        reason: r.reason,
        suggestion: parseSuggestion(r.suggestionJson),
        hints: parseHints(r.hintsJson),
        model: r.model,
        endpointHost: r.endpointHost,
        pages: r.pages,
        bytesSent: r.bytesSent,
        durationMs: r.durationMs,
        trigger: r.trigger,
        createdBy: r.createdBy,
        createdAt: r.createdAt,
      },
    ];
  });
}

export function mergeRows(rows: readonly IncomingExtractionRow[]): MergedSuggestion {
  return mergeSuggestions(rows);
}

export async function getIncomingExtractions(orgId: string, id: string): Promise<{ rows: IncomingExtractionRow[]; merged: MergedSuggestion }> {
  const inv = await dbInternal.incomingInvoice.findFirst({ where: { id, orgId }, select: { id: true } });
  if (!inv) throw new NotFoundError(NOT_FOUND);
  const rows = await loadIncomingExtractions(orgId, id);
  return { rows, merged: mergeSuggestions(rows) };
}
