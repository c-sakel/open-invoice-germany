/**
 * Fehlerabbildung der Einnahmen fuer REST: fehlende oder unpassende Angaben 422, Zustand und Dubletten 409, dieselbe Datei
 * 409 ALREADY_RECEIVED mit `incomeId`. Der fachliche Code steht in `reason`, das Feld in `details.field`. Dateifehler wie
 * bei den Eingangsrechnungen; alles andere laeuft durch das allgemeine Mapping von withApi.
 */
import { NextResponse } from "next/server";
import { IncomeError, type IncomeErrorCode } from "@/domain/income/errors";
import { incomingErrorResponse } from "./incoming-errors";

const UNPROCESSABLE: ReadonlySet<IncomeErrorCode> = new Set([
  "FIELD_MISSING", "AMOUNT_ZERO", "TAX_MISMATCH", "TAX_NOT_ALLOWED", "SCHEME_NOT_ALLOWED", "VAT_ID_MISSING", "CUSTOMER_NOT_FOUND", "DATE_INVALID", "DELIVERY_INVALID", "DUE_BEFORE_ISSUE",
  "CORRECTION_TARGET", "OSS_COUNTRY", "SKONTO_NOT_ALLOWED", "PAYMENT_DATE_INVALID",
]);

export function incomeErrorResponse(e: unknown): NextResponse | null {
  if (!(e instanceof IncomeError)) return incomingErrorResponse(e);
  if (e.code === "DUPLICATE_FILE") {
    return NextResponse.json({ error: { code: "ALREADY_RECEIVED", message: e.message, reason: e.code, details: { incomeId: e.existingId ?? null } } }, { status: 409 });
  }
  const status = UNPROCESSABLE.has(e.code) ? 422 : 409;
  return NextResponse.json(
    { error: { code: status === 422 ? "UNPROCESSABLE" : "CONFLICT", message: e.message, reason: e.code, ...(e.path !== undefined ? { details: { field: e.path } } : {}) } },
    { status },
  );
}

export async function withIncomeErrors(run: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await run();
  } catch (e) {
    const mapped = incomeErrorResponse(e);
    if (mapped) return mapped;
    throw e;
  }
}
