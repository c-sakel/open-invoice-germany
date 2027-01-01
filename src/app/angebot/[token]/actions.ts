"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { decideOffer } from "@/domain/quote-share/decide";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import type { ActionResult } from "@/app/actions/result";
import { runOfferDecision } from "@/app/angebot/decision";
import { docStrings } from "@/lib/i18n/doc";

/**
 * Einzige oeffentliche Schreibaktion der Angebotsseite (Phase 3b, Task 3). Ruft
 * ausschliesslich `decideOffer` auf — Zod-Validierung und Rate-Limiting laufen dort
 * (Domain, kein Bypass ueber die Action). IP kommt aus `cf-connecting-ip`/
 * `x-forwarded-for` (Ruling).
 */
export async function decideOfferAction(
  token: string,
  _prev: ActionResult,
  fd: FormData,
): Promise<ActionResult> {
  // Ohne Anmeldung aufrufbar: Argumente sind erst nach dieser Pruefung, was die Typen sagen.
  if (typeof token !== "string" || !(fd instanceof FormData)) return { ok: false, error: docStrings("de").publicOffer.errors.generic };
  const res = await runOfferDecision(fd, async (raw, seen) => {
    const ip = clientIpFromHeaders(await headers()) ?? undefined;
    await decideOffer(token, raw, { ip, seen });
  });
  if (res.ok) revalidatePath(`/angebot/${token}`);
  return res;
}
