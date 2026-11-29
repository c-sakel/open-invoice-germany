/**
 * Typen der KI-Auslesung. Der Anbieter bekommt nur Belegseiten (Bilder) oder Belegtext und
 * feste Hinweise; nie Dateinamen, Firmendaten oder interne Notizen.
 */
import type { ExtractionSuggestion } from "@/schemas/extraction";

export type ExtractionImageMime = "image/jpeg" | "image/png";

export interface ExtractionImage {
  mime: ExtractionImageMime;
  data: Buffer;
}

export type ExtractionProviderInput = { kind: "images"; images: ExtractionImage[] } | { kind: "text"; text: string };

/** Feste Hinweise; keine Daten der Firma. */
export interface ExtractionHints {
  currencyDefault: "EUR";
  locale: "de-DE";
}

export const DEFAULT_EXTRACTION_HINTS: ExtractionHints = { currencyDefault: "EUR", locale: "de-DE" };

export interface ProviderResult {
  suggestion: ExtractionSuggestion;
  /** Modellkennung laut Antwort (sonst die eingestellte), hoechstens 100 Zeichen. */
  model: string;
  bytesSent: number;
  durationMs: number;
}

export interface ExtractionProvider {
  extract(input: ExtractionProviderInput, hints: ExtractionHints): Promise<ProviderResult>;
}

export interface ExtractionTransportRequest {
  /** Vollstaendige Adresse (`<Endpunkt>/chat/completions`). */
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  maxRequestBytes: number;
  maxResponseBytes: number;
}

export interface ExtractionTransportResponse {
  status: number;
  body: string;
}

/** Einziger Netzpunkt; Tests injizieren eine Attrappe. Fehler nur als `ExtractionError`. */
export type ExtractionTransport = (req: ExtractionTransportRequest) => Promise<ExtractionTransportResponse>;
