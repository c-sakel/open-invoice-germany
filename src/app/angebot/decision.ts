/**
 * Gemeinsamer Ablauf der oeffentlichen Entscheidung ueber ein Angebot: Formular lesen, entscheiden lassen, Fehler in
 * der Belegsprache zurueckgeben. Genutzt vom Annahme-Link und vom Kundenportal.
 */
import { z } from "zod";
import { AlreadyDecidedError, InvalidShareLinkError, OfferChangedError } from "@/domain/quote-share/decide";
import { RateLimitError } from "@/lib/rate-limit";
import type { ActionResult } from "@/app/actions/result";
import { docStrings, type DocLanguage, type DocStrings } from "@/lib/i18n/doc";

const LangSchema = z.enum(["de", "en"]).catch("de");

/**
 * G5: Zod-Fehler auf feste Feldtexte in der Belegsprache mappen — NIE den rohen Zod-Pfad oder die
 * Zod-Meldung an den Kunden durchreichen (Sicherheitsregel: Fehlertexte ohne Zod-Pfade).
 * Unbekannte Felder/Codes fallen auf eine generische Meldung zurueck.
 */
function fieldError(err: z.ZodError, t: DocStrings["publicOffer"]["errors"]): string {
  for (const issue of err.issues) {
    const field = issue.path[0];
    if (field === "name") return t.name;
    if (field === "email") return t.email;
    if (field === "comment") return t.comment;
    if (field === "decision") return t.decision;
  }
  return t.generic;
}

/** `decide` erhaelt die ungepruefte Eingabe und die Pruefsumme der angezeigten Fassung; geprueft wird im Domaincode. */
export async function runOfferDecision(
  fd: FormData,
  decide: (raw: Record<string, unknown>, seen: string) => Promise<unknown>,
  opts: { closedText?: (t: DocStrings) => string } = {},
): Promise<ActionResult> {
  const lang: DocLanguage = LangSchema.parse(fd.get("lang"));
  const strings = docStrings(lang);
  const t = strings.publicOffer.errors;
  try {
    await decide(
      { decision: fd.get("decision"), name: fd.get("name"), email: fd.get("email"), comment: fd.get("comment") || undefined },
      String(fd.get("seen") ?? ""),
    );
  } catch (e) {
    if (e instanceof z.ZodError) return { ok: false, error: fieldError(e, t) };
    if (e instanceof InvalidShareLinkError) return { ok: false, error: opts.closedText?.(strings) ?? t.invalidLink };
    if (e instanceof AlreadyDecidedError) return { ok: false, error: t.alreadyDecided };
    if (e instanceof OfferChangedError) return { ok: false, error: t.changed };
    if (e instanceof RateLimitError) return { ok: false, error: t.tooMany };
    console.error("Angebotsentscheidung:", e);
    return { ok: false, error: t.saveFailed };
  }
  return { ok: true };
}
