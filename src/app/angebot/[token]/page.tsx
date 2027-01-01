import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { offerFingerprint, resolveShareToken } from "@/domain/quote-share/link";
import { docStrings, resolveDocLanguage, formatDocDate } from "@/lib/i18n/doc";
import { rateLimit, RateLimitError } from "@/lib/rate-limit";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { DecisionForm } from "@/components/offer/DecisionForm";
import { OfferView, offerTitle } from "@/components/offer/OfferView";
import { decideOfferAction } from "./actions";

export const dynamic = "force-dynamic";

const PAGE_RATE_LIMIT = 60;
const PAGE_RATE_WINDOW_MS = 60_000;

/**
 * Oeffentliche Angebotsseite (kein Login, Phase 3b). Zeigt AUSSCHLIESSLICH Daten aus
 * `resolveShareToken` (Seller-Snapshot, Positionen, Betraege, Kopf-/Fusstext) — nie
 * `internalNotes`, nie Kundendaten ueber die Adresse hinaus, nie Org-IDs. `null` (jeder
 * Ungueltigkeitsfall: unbekannt/abgelaufen/widerrufen/archiviert) fuehrt einheitlich zu
 * 404, ohne Unterscheidung (Sicherheitsregel).
 */
export default async function AngebotPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  // W4: Rate-Limit je IP fuer die oeffentliche Lesevariante der Seite.
  const h = await headers();
  const ip = clientIpFromHeaders(h) ?? undefined;
  if (ip) {
    try {
      rateLimit(`public:ip:${ip}`, { limit: PAGE_RATE_LIMIT, windowMs: PAGE_RATE_WINDOW_MS });
    } catch (e) {
      if (e instanceof RateLimitError) {
        // Sprache ist vor der Token-Aufloesung unbekannt -> zweisprachig.
        const de = docStrings("de").publicOffer.rateLimit;
        const en = docStrings("en").publicOffer.rateLimit;
        return (
          <div className="rounded-lg bg-seal-tint/12 p-6 text-center">
            <p className="text-lg font-medium text-seal">
              {de.title} / {en.title}
            </p>
            <p className="mt-2 text-sm text-seal">
              {de.hint} / {en.hint}
            </p>
          </div>
        );
      }
      throw e;
    }
  }

  const resolved = await resolveShareToken(token);
  if (!resolved) notFound();

  const { link, quote } = resolved;
  const lang = resolveDocLanguage(quote.language);
  const t = docStrings(lang).publicOffer;

  if (link.decidedAt) {
    return (
      <div lang={lang} className="space-y-4">
        <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">
          {offerTitle(quote, lang)}
        </h1>
        <div className="card p-6 text-center">
          <p className="text-lg font-medium text-ink">
            {t.thanks(formatDocDate(link.decidedAt, lang), link.decision === "ACCEPTED")}
          </p>
          <p className="mt-2 text-sm text-ink-muted">{t.noFurtherDecision}</p>
        </div>
      </div>
    );
  }

  return (
    <OfferView quote={quote} pdfHref={`/api/public/angebot/${token}/pdf`}>
      <DecisionForm decide={decideOfferAction.bind(null, token)} seen={offerFingerprint(quote)} lang={lang} strings={t.form} />
    </OfferView>
  );
}
