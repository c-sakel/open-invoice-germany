"use server";

import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { runOfferDecision } from "@/app/angebot/decision";
import type { ActionResult } from "@/app/actions/result";
import { resolvePortalToken } from "@/domain/portal/link";
import { decidePortalOffer } from "@/domain/portal/offers";
import { enterPostalCode, portalGate, postalCookieName } from "@/domain/portal/postal";
import { enforcePortalRateLimit } from "@/domain/portal/rate-limit";
import { portalCompanyName } from "@/domain/portal/view";
import { InvalidShareLinkError } from "@/domain/quote-share/decide";
import { isSecureRequest } from "@/lib/auth/cookie-secure";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { docStrings, resolveDocLanguage } from "@/lib/i18n/doc";
import { RateLimitError } from "@/lib/rate-limit";
import { postalMessage } from "./postal-message";

const ACTION_RATE_LIMIT = 20;

/** Postleitzahl im Kundenportal pruefen (ohne Anmeldung). Der Zaehler gegen Durchprobieren steht am Link. */
export async function enterPostalCodeAction(token: string, _prev: ActionResult, fd: FormData): Promise<ActionResult> {
  const generic = docStrings("de").publicOffer.errors.generic;
  if (typeof token !== "string" || !(fd instanceof FormData)) return { ok: false, error: generic };
  const h = await headers();
  try {
    enforcePortalRateLimit({ ip: clientIpFromHeaders(h), token, scope: "page", tokenLimit: ACTION_RATE_LIMIT });
  } catch (e) {
    if (e instanceof RateLimitError) return { ok: false, error: docStrings("de").publicOffer.errors.tooMany };
    throw e;
  }
  const link = await resolvePortalToken(token);
  if (!link) return { ok: false, error: docStrings("de").publicOffer.errors.invalidLink };
  const { gate, cookie } = await enterPostalCode(link, String(fd.get("postalCode") ?? ""));
  if (!gate.open) return { ok: false, error: postalMessage(gate, await portalCompanyName(link.orgId), resolveDocLanguage(link.language)) };
  if (cookie) (await cookies()).set(postalCookieName(link), cookie.value, { httpOnly: true, sameSite: "lax", secure: isSecureRequest(h), path: "/", maxAge: cookie.maxAge });
  revalidatePath(`/portal/${token}`, "layout");
  return { ok: true };
}

/** Angebot im Kundenportal annehmen oder ablehnen (ohne Anmeldung); entschieden wird ueber `decideOffer`. */
export async function decidePortalOfferAction(token: string, quoteId: string, _prev: ActionResult, fd: FormData): Promise<ActionResult> {
  if (typeof token !== "string" || typeof quoteId !== "string" || !(fd instanceof FormData)) return { ok: false, error: docStrings("de").publicOffer.errors.generic };
  const res = await runOfferDecision(
    fd,
    async (raw, seen) => {
      const ip = clientIpFromHeaders(await headers());
      enforcePortalRateLimit({ ip, token, scope: "page", tokenLimit: ACTION_RATE_LIMIT });
      const link = await resolvePortalToken(token);
      if (!link) throw new InvalidShareLinkError();
      if (link.requirePostalCode && !(await portalGate(link, (await cookies()).get(postalCookieName(link))?.value)).open) throw new InvalidShareLinkError();
      await decidePortalOffer(link, quoteId, raw, { ip: ip ?? undefined, seen });
    },
    { closedText: (t) => t.publicPortal.offers.closed },
  );
  if (res.ok) revalidatePath(`/portal/${token}`, "layout");
  return res;
}
