/**
 * Fehlerabbildung der Eingangsrechnungen fuer REST: nicht lesbare oder unsichere Datei (422 mit
 * fachlichem Code in `reason`), zu grosse Datei (413), bereits angenommene Datei (409
 * ALREADY_RECEIVED mit `incomingInvoiceId`) und ausgelastete Annahme (503). Meldungen enthalten nie
 * Dateiinhalt. Ablauffehler (Status, Zuordnung, Kopfdaten von Hand) tragen den fachlichen Code in `reason`
 * und Felder in `details`; zu grosse Uebergabe 413. Alle anderen Fehler laufen durch das allgemeine Mapping von withApi.
 */
import { NextResponse } from "next/server";
import { ExtractionError, IncomingBusyError, IncomingDuplicateError, IncomingFormatError, IncomingWorkflowError, type ExtractionErrorCode } from "@/domain/incoming/errors";
import { IncomingHandoverTooLargeError } from "@/domain/incoming/handover";

/** Auslesefehler -> HTTP: Zustand/Konfiguration 409, Tageslimit 429, nicht auslesbar 422, Auslesedienst 502 (fester Text, nie Antwortinhalt). */
const EXTRACTION_HTTP: Record<ExtractionErrorCode, { status: number; code: "CONFLICT" | "RATE_LIMITED" | "UNPROCESSABLE" | "INTERNAL" }> = {
  NOT_ENABLED: { status: 409, code: "CONFLICT" },
  E_INVOICE_AUTHORITATIVE: { status: 409, code: "CONFLICT" },
  STATUS_LOCKED: { status: 409, code: "CONFLICT" },
  LIMIT_REACHED: { status: 429, code: "RATE_LIMITED" },
  RATE_LIMITED: { status: 429, code: "RATE_LIMITED" },
  NO_CONTENT: { status: 422, code: "UNPROCESSABLE" },
  TOO_LARGE: { status: 422, code: "UNPROCESSABLE" },
  HOST_NOT_ALLOWED: { status: 502, code: "INTERNAL" },
  NETWORK_BLOCKED: { status: 502, code: "INTERNAL" },
  AUTH: { status: 502, code: "INTERNAL" },
  SERVER: { status: 502, code: "INTERNAL" },
  TIMEOUT: { status: 502, code: "INTERNAL" },
  INVALID_RESPONSE: { status: 502, code: "INTERNAL" },
};

export function incomingErrorResponse(e: unknown): NextResponse | null {
  if (e instanceof ExtractionError) {
    const m = EXTRACTION_HTTP[e.code];
    return NextResponse.json({ error: { code: m.code, message: e.message, reason: e.code } }, { status: m.status, ...(m.status === 429 && e.code !== "LIMIT_REACHED" ? { headers: { "Retry-After": "60" } } : {}) });
  }
  if (e instanceof IncomingFormatError) {
    if (e.code === "TOO_LARGE") return NextResponse.json({ error: { code: "PAYLOAD_TOO_LARGE", message: e.message, reason: e.code } }, { status: 413 });
    return NextResponse.json({ error: { code: "UNPROCESSABLE", message: e.message, reason: e.code } }, { status: 422 });
  }
  if (e instanceof IncomingDuplicateError) {
    return NextResponse.json(
      { error: { code: "ALREADY_RECEIVED", message: e.message, details: { incomingInvoiceId: e.existingId } } },
      { status: 409 },
    );
  }
  if (e instanceof IncomingBusyError) {
    return NextResponse.json({ error: { code: "INTERNAL", message: e.message, reason: "BUSY" } }, { status: 503, headers: { "Retry-After": "10" } });
  }
  if (e instanceof IncomingWorkflowError) {
    const code = e.status === 409 ? "CONFLICT" : e.status === 400 ? "VALIDATION" : "UNPROCESSABLE";
    return NextResponse.json(
      { error: { code, message: e.message, reason: e.code, ...(e.details !== undefined ? { details: e.details } : {}) } },
      { status: e.status },
    );
  }
  if (e instanceof IncomingHandoverTooLargeError) {
    return NextResponse.json({ error: { code: "PAYLOAD_TOO_LARGE", message: e.message } }, { status: 413 });
  }
  return null;
}

export async function withIncomingErrors(run: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await run();
  } catch (e) {
    const mapped = incomingErrorResponse(e);
    if (mapped) return mapped;
    throw e;
  }
}
