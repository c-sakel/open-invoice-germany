/**
 * Gemeinsamer Einlass der Portalseiten: Abruflimit, Link aufloesen (jeder Ungueltigkeitsfall ist ein 404), dann die
 * Postleitzahl, wenn die Firma sie verlangt. Vor der richtigen Postleitzahl steht auf der Seite nur der Firmenname.
 */
import type { ReactElement } from "react";
import { notFound } from "next/navigation";
import { cookies, headers } from "next/headers";
import { resolvePortalToken, type ResolvedPortalLink } from "@/domain/portal/link";
import { portalGate, postalCookieName } from "@/domain/portal/postal";
import { enforcePortalRateLimit } from "@/domain/portal/rate-limit";
import { portalCompanyName } from "@/domain/portal/view";
import { docStrings, resolveDocLanguage } from "@/lib/i18n/doc";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { RateLimitError } from "@/lib/rate-limit";
import { PostalCodeForm } from "@/components/portal/PostalCodeForm";
import { enterPostalCodeAction } from "./actions";
import { postalMessage } from "./postal-message";

const PAGE_RATE_LIMIT = 60;

export async function openPortal(token: string): Promise<{ link: ResolvedPortalLink; stop?: undefined } | { link?: undefined; stop: ReactElement }> {
  const h = await headers();
  try {
    enforcePortalRateLimit({ ip: clientIpFromHeaders(h), token, scope: "page", tokenLimit: PAGE_RATE_LIMIT });
  } catch (e) {
    if (!(e instanceof RateLimitError)) throw e;
    // Die Sprache ist vor der Token-Aufloesung unbekannt -> zweisprachig.
    const de = docStrings("de").publicPortal.rateLimit;
    const en = docStrings("en").publicPortal.rateLimit;
    return {
      stop: (
        <div className="rounded-lg bg-seal-tint/12 p-6 text-center">
          <p className="text-lg font-medium text-seal">
            {de.title} / {en.title}
          </p>
          <p className="mt-2 text-sm text-seal">
            {de.hint} / {en.hint}
          </p>
        </div>
      ),
    };
  }

  const link = await resolvePortalToken(token);
  if (!link) notFound();
  if (!link.requirePostalCode) return { link };

  const gate = await portalGate(link, (await cookies()).get(postalCookieName(link))?.value);
  if (gate.open) return { link };
  const lang = resolveDocLanguage(link.language);
  const t = docStrings(lang).publicPortal;
  const company = await portalCompanyName(link.orgId);
  return {
    stop: (
      <div lang={lang} className="mx-auto max-w-md space-y-4">
        <p className="text-sm text-ink-soft">{company}</p>
        {gate.reason === "ASK" ? (
          <PostalCodeForm enter={enterPostalCodeAction.bind(null, token)} strings={{ heading: t.postal.heading, intro: t.postal.intro(company), label: t.postal.label, submit: t.postal.submit, checking: t.postal.checking }} />
        ) : (
          <p role="status" className="card p-6 text-ink">
            {postalMessage(gate, company, lang)}
          </p>
        )}
      </div>
    ),
  };
}
