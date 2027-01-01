import Link from "next/link";
import { notFound } from "next/navigation";
import { recordPortalEvent } from "@/domain/portal/events";
import { loadPortalOffer, type PortalOfferStatus } from "@/domain/portal/offers";
import { offerFingerprint, type ResolvedQuote } from "@/domain/quote-share/link";
import { docStrings, formatDocDate, resolveDocLanguage, type DocLanguage } from "@/lib/i18n/doc";
import { DecisionForm } from "@/components/offer/DecisionForm";
import { OfferView } from "@/components/offer/OfferView";
import { openPortal } from "../../open-portal";
import { decidePortalOfferAction } from "../../actions";

export const dynamic = "force-dynamic";

function noticeText(status: PortalOfferStatus, quote: ResolvedQuote, lang: DocLanguage): string | null {
  const t = docStrings(lang).publicPortal.offers;
  const on = formatDocDate(quote.decidedAt ?? quote.updatedAt, lang);
  if (status === "ACCEPTED") return t.accepted(on);
  if (status === "REJECTED") return t.rejected(on);
  return status === "EXPIRED" ? t.expired : null;
}

/** Ein Angebot oder eine Auftragsbestaetigung im Kundenportal; offene Angebote lassen sich hier beantworten. */
export default async function PortalOfferPage({ params }: { params: Promise<{ token: string; id: string }> }) {
  const { token, id } = await params;
  const { link, stop } = await openPortal(token);
  if (stop) return stop;

  const offer = await loadPortalOffer(link, id);
  if (!offer) notFound();
  await recordPortalEvent(link, { kind: "VIEW" });

  const { quote, status } = offer;
  const lang = resolveDocLanguage(quote.language);
  const notice = noticeText(status, quote, lang);
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link href={`/portal/${token}`} className="inline-flex min-h-8 items-center text-sm text-pen hover:underline">
        ← {docStrings(link.language === "en" ? "en" : "de").publicPortal.offers.back}
      </Link>
      <OfferView
        quote={quote}
        pdfHref={`/api/public/portal/${token}/QUOTE/${quote.id}/PDF`}
        notice={
          notice && (
            <p role="status" className="card p-4 font-medium text-ink">
              {notice}
            </p>
          )
        }
      >
        {status === "OPEN" && (
          <DecisionForm decide={decidePortalOfferAction.bind(null, token, quote.id)} seen={offerFingerprint(quote)} lang={lang} strings={docStrings(lang).publicOffer.form} />
        )}
      </OfferView>
    </div>
  );
}
