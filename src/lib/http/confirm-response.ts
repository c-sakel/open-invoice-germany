/** Bestätigung in Routen: Der Nachweis reist als `confirm` im Body mit und kommt nie bis zur Fachlogik. */
import { NextResponse } from "next/server";
import type { ConfirmationError } from "@/domain/auth/confirm-error";

export function splitProof(raw: unknown): { body: unknown; proof: unknown } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { body: raw, proof: undefined };
  const { confirm, ...body } = raw as Record<string, unknown>;
  return { body, proof: confirm };
}

/** 403 mit `confirm` (womit sich das Konto ausweisen kann), 429 während einer Sperre. */
export function confirmationResponse(e: ConfirmationError): NextResponse {
  const locked = e.retryAfterMs !== null;
  return NextResponse.json(
    { error: e.message, confirm: e.means },
    { status: locked ? 429 : 403, headers: { "cache-control": "no-store", ...(locked ? { "Retry-After": String(Math.ceil(e.retryAfterMs! / 1000)) } : {}) } },
  );
}
