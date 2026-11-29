/**
 * Kern der Server-Actions der Einstellungen „Belege auslesen“: gleiche Domainfunktionen und Schemas wie REST/MCP,
 * mit festen Texten für die Oberfläche. Die Organisation kommt vom Aufrufer (Sitzung). Der Schlüssel verlässt diese
 * Schicht nie; Servertexte werden nie weitergegeben.
 */
import { ZodError } from "zod";
import { describeError } from "@/lib/safe-error";
import { ExtractionError } from "@/domain/incoming/errors";
import { disableExtraction, enableExtraction, saveExtractionSettings, testExtractionConnection } from "@/domain/extraction/settings";
import { getExtractionStatus, type ExtractionStatus } from "@/domain/extraction/status";
import type { ExtractionTransport } from "@/lib/extraction/types";
import { extractionErrorText, GENERIC_EXTRACTION_ERROR } from "./extraction-ui";

export interface ExtractionClientView {
  enabled: boolean;
  hostNotAllowed: boolean;
  autoExtract: boolean;
  endpointUrl: string;
  endpointHost: string | null;
  model: string;
  keySet: boolean;
  dailyLimit: number;
  maxPages: number;
  usedToday: number;
  privacyAcceptedAt: string | null;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
  /** Einschalten möglich: Test erfolgreich, Host freigegeben, noch aus. */
  canEnable: boolean;
}

/** Serialisierbare Sicht; enthält nie einen Schlüssel, nur „gesetzt“ ja/nein. */
export function toExtractionClientView(s: ExtractionStatus): ExtractionClientView {
  return {
    enabled: s.enabled,
    hostNotAllowed: s.hostNotAllowed,
    autoExtract: s.autoExtract,
    endpointUrl: s.endpointUrl ?? "",
    endpointHost: s.endpointHost,
    model: s.model ?? "",
    keySet: s.keySet,
    dailyLimit: s.dailyLimit,
    maxPages: s.maxPages,
    usedToday: s.usedToday,
    privacyAcceptedAt: s.privacyAcceptedAt?.toISOString() ?? null,
    lastTestAt: s.lastTestAt?.toISOString() ?? null,
    lastTestOk: s.lastTestOk,
    lastTestError: s.lastTestError,
    canEnable: !s.enabled && s.endpointHost !== null && s.lastTestOk === true,
  };
}

export type UiResult<T> = { ok: true; data: T } | { ok: false; error: string };

function failure(e: unknown, what: string): { ok: false; error: string } {
  if (e instanceof ZodError) return { ok: false, error: "Ungültige Eingabe. Bitte Endpunkt (URL), Modell, Limit und Seitenzahl prüfen." };
  if (e instanceof ExtractionError) return { ok: false, error: extractionErrorText(e.code) };
  console.error(`Belege auslesen ${what}:`, describeError(e));
  return { ok: false, error: GENERIC_EXTRACTION_ERROR };
}

export async function loadExtractionViewCore(orgId: string): Promise<ExtractionClientView> {
  return toExtractionClientView(await getExtractionStatus(orgId));
}

export async function saveExtractionCore(orgId: string, actor: string, input: unknown): Promise<UiResult<ExtractionClientView>> {
  try {
    return { ok: true, data: toExtractionClientView(await saveExtractionSettings(orgId, input, actor)) };
  } catch (e) {
    return failure(e, "Speichern");
  }
}

/** Verbindungstest; `transport` nur für Tests (Attrappe). Ein fehlgeschlagener Test ist ein Ergebnis, kein Fehler der Aktion. */
export async function testExtractionCore(orgId: string, actor: string, transport?: ExtractionTransport): Promise<UiResult<{ ok: boolean; message: string | null; view: ExtractionClientView }>> {
  try {
    const r = await testExtractionConnection(orgId, actor, transport ? { transport } : {});
    return { ok: true, data: { ok: r.ok, message: r.ok ? null : extractionErrorText(r.error), view: await loadExtractionViewCore(orgId) } };
  } catch (e) {
    return failure(e, "Verbindungstest");
  }
}

export async function enableExtractionCore(orgId: string, actor: string, input: unknown): Promise<UiResult<ExtractionClientView>> {
  try {
    return { ok: true, data: toExtractionClientView(await enableExtraction(orgId, input, actor)) };
  } catch (e) {
    return failure(e, "Einschalten");
  }
}

export async function disableExtractionCore(orgId: string, actor: string): Promise<UiResult<ExtractionClientView>> {
  try {
    return { ok: true, data: toExtractionClientView(await disableExtraction(orgId, actor)) };
  } catch (e) {
    return failure(e, "Ausschalten");
  }
}
