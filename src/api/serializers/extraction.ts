import "../openapi-zod-init";
import { z } from "zod";
import { extractionHintCodeSchema, extractionSuggestionSchema, type ExtractionSuggestion } from "@/schemas/extraction";
import type { IncomingExtractionRow } from "@/domain/incoming/extract/read";
import { EXTRACTION_ORIGINS, type ExtractionOrigin, type MergedSuggestion } from "@/domain/incoming/extract/merge";
import type { ExtractionStatus } from "@/domain/extraction/status";
import { maskIban } from "@/lib/iban";
import { iso } from "./common";

/** Vorschlag mit maskierter IBAN (REST und MCP geben die volle IBAN nie aus). */
function maskSuggestion(s: ExtractionSuggestion | null): ExtractionSuggestion | null {
  return s === null ? null : { ...s, iban: s.iban === null ? null : maskIban(s.iban) };
}

/** Auslesezeile ohne Rohdaten: Quelle, Status, Hinweise, Zeitpunkt, Modell, Dauer und der Vorschlag (IBAN maskiert). */
export function serializeExtractionRow(r: IncomingExtractionRow) {
  return {
    id: r.id,
    source: r.source,
    status: r.status,
    reason: r.reason,
    suggestion: maskSuggestion(r.suggestion),
    hints: r.hints,
    model: r.model,
    endpointHost: r.endpointHost,
    pages: r.pages,
    durationMs: r.durationMs,
    trigger: r.trigger,
    createdBy: r.createdBy,
    createdAt: iso(r.createdAt),
  };
}

/** Zusammengefuehrter Vorschlag mit Herkunft je Feld; die IBAN ist maskiert, `ibanUnconfirmed` kennzeichnet IBANs aus KI und Texterkennung. */
export function serializeMergedSuggestion(m: MergedSuggestion) {
  const fields: Record<string, { value: unknown; origin: ExtractionOrigin; extractionId: string }> = {};
  for (const [key, entry] of Object.entries(m.fields)) {
    if (entry === undefined) continue;
    fields[key] = { value: key === "iban" && typeof entry.value === "string" ? maskIban(entry.value) : entry.value, origin: entry.origin, extractionId: entry.extractionId };
  }
  return { fields, hints: m.hints, plausible: m.plausible, ibanUnconfirmed: m.ibanUnconfirmed };
}

export function serializeIncomingExtractions(r: { rows: IncomingExtractionRow[]; merged: MergedSuggestion }) {
  return { extractions: r.rows.map(serializeExtractionRow), merged: serializeMergedSuggestion(r.merged) };
}

export function serializeExtractionStatus(s: ExtractionStatus) {
  return {
    enabled: s.enabled,
    hostNotAllowed: s.hostNotAllowed,
    autoExtract: s.autoExtract,
    endpointHost: s.endpointHost,
    model: s.model,
    keySet: s.keySet,
    dailyLimit: s.dailyLimit,
    maxPages: s.maxPages,
    usedToday: s.usedToday,
    privacyAccepted: s.privacyAcceptedAt !== null,
    lastTestAt: iso(s.lastTestAt),
    lastTestOk: s.lastTestOk,
  };
}

// ── OpenAPI-Schemas ──────────────────────────────────────────────────────────────
export const extractionRowSchema = z.object({
  id: z.string(),
  source: z.enum(EXTRACTION_ORIGINS),
  status: z.enum(["OK", "EMPTY", "IMPLAUSIBLE", "FAILED"]),
  reason: z.string().nullable().describe("Fester Code, z. B. NO_TEXT, NOTHING_FOUND, TIMEOUT"),
  suggestion: extractionSuggestionSchema.nullable().describe("Vorschlag; IBAN maskiert. Nie eine Buchung"),
  hints: z.array(extractionHintCodeSchema),
  model: z.string().nullable(),
  endpointHost: z.string().nullable(),
  pages: z.number().int(),
  durationMs: z.number().int(),
  trigger: z.string(),
  createdBy: z.string(),
  createdAt: z.string().nullable(),
});

const originSchema = z.enum(EXTRACTION_ORIGINS);

export const mergedSuggestionSchema = z.object({
  fields: z.record(z.string(), z.object({ value: z.unknown(), origin: originSchema, extractionId: z.string() })).describe("Wert und Herkunft je Feld; IBAN maskiert"),
  hints: z.array(extractionHintCodeSchema),
  plausible: z.boolean(),
  ibanUnconfirmed: z.boolean().describe("IBAN stammt aus der KI-Auslesung oder der Texterkennung: gilt als unbestaetigt"),
});

export const incomingExtractionsSchema = z.object({ extractions: z.array(extractionRowSchema), merged: mergedSuggestionSchema });

export const extractResultSchema = z.object({
  extraction: extractionRowSchema,
  plausible: z.boolean(),
});

export const extractionStatusSchema = z.object({
  enabled: z.boolean().describe("Eingeschaltet und Host freigegeben"),
  hostNotAllowed: z.boolean(),
  autoExtract: z.boolean(),
  endpointHost: z.string().nullable().describe("Nur der Host, nie die volle Adresse"),
  model: z.string().nullable(),
  keySet: z.boolean().describe("Ein Schluessel ist hinterlegt (nie der Schluessel selbst)"),
  dailyLimit: z.number().int(),
  maxPages: z.number().int(),
  usedToday: z.number().int(),
  privacyAccepted: z.boolean(),
  lastTestAt: z.string().nullable(),
  lastTestOk: z.boolean().nullable(),
});
