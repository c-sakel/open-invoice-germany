import { NextResponse } from "next/server";
import { z } from "zod";
import { MailNotConfiguredError } from "@/domain/email/settings";
import { AuthRequiredError, authRequiredResponse } from "@/lib/auth/require-session";
import { validationResponse } from "@/lib/http/validation-response";
import { RateLimitError } from "@/lib/rate-limit";
import { describeError } from "@/lib/safe-error";

const NO_STORE = { "cache-control": "no-store" };

/** Gemeinsame Huelle fuer Vorschau und Versand: JSON-Pflicht, feste Fehlertexte. */
export async function bulkSendJson(req: Request, run: (body: unknown) => Promise<unknown>): Promise<Response> {
  try {
    if (!req.headers.get("content-type")?.startsWith("application/json")) {
      return NextResponse.json({ error: "Bitte JSON senden." }, { status: 415, headers: NO_STORE });
    }
    return NextResponse.json(await run(await req.json()), { headers: NO_STORE });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof MailNotConfiguredError) return NextResponse.json({ error: "MAIL_NOT_CONFIGURED" }, { status: 409, headers: NO_STORE });
    if (e instanceof z.ZodError) return validationResponse(e, NO_STORE);
    if (e instanceof SyntaxError) return NextResponse.json({ error: "Ungültiges JSON im Request-Body." }, { status: 400, headers: NO_STORE });
    if (e instanceof RateLimitError) {
      return NextResponse.json({ error: "Zu viele Anfragen. Bitte kurz warten." }, { status: 429, headers: { ...NO_STORE, "retry-after": String(Math.ceil(e.retryAfterMs / 1000)) } });
    }
    console.error("[bulk-send] Route", describeError(e));
    return NextResponse.json({ error: "Das hat nicht geklappt. Bitte noch einmal versuchen." }, { status: 500, headers: NO_STORE });
  }
}
