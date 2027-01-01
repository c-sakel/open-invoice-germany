import { loadPortalView } from "@/domain/portal/view";
import { recordPortalEvent } from "@/domain/portal/events";
import { docStrings, formatDocDate, formatDocMoney } from "@/lib/i18n/doc";
import { PortalDocumentTable } from "@/components/portal/PortalDocumentTable";
import { PortalOfferList } from "@/components/portal/PortalOfferList";
import { openPortal } from "./open-portal";

export const dynamic = "force-dynamic";

/**
 * Oeffentliches Kundenportal (kein Login). Zeigt ausschliesslich die Whitelist-Projektion aus
 * `loadPortalView`. Jeder Ungueltigkeitsfall des Links fuehrt einheitlich zu 404.
 */
export default async function PortalPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  const { link, stop } = await openPortal(token);
  if (stop) return stop;

  const view = await loadPortalView(link);
  await recordPortalEvent(link, { kind: "VIEW" });

  const lang = view.language;
  const t = docStrings(lang).publicPortal;

  return (
    <div lang={lang} className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">{t.title}</h1>
        <p className="text-sm text-ink-soft">{view.company.name}</p>
        <p className="text-sm text-ink-muted">{t.greeting(view.customerName)}</p>
      </header>

      <section className="card p-5 text-sm">
        <h2 className="mb-2 font-semibold text-ink">{t.openItemsHeading}</h2>
        {view.openItems.length === 0 ? (
          <p className="text-ink-soft">{t.noOpenItems}</p>
        ) : (
          <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-ink-soft">
            {view.openItems.map((o) => (
              <div key={o.currency} className="contents">
                <dt>{t.openAmount} ({o.currency})</dt>
                <dd className="text-right font-medium tabular-nums text-ink">{formatDocMoney(o.openCents, o.currency, lang)}</dd>
                {o.overdueCents > 0 && (
                  <>
                    <dt className="text-stamp">{t.overdueAmount}</dt>
                    <dd className="text-right tabular-nums text-stamp">{formatDocMoney(o.overdueCents, o.currency, lang)}</dd>
                  </>
                )}
              </div>
            ))}
          </dl>
        )}
      </section>

      {view.offers.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold text-ink">{t.offers.heading}</h2>
          <PortalOfferList offers={view.offers} token={token} lang={lang} />
        </section>
      )}

      <section className="space-y-2">
        <h2 className="font-semibold text-ink">{t.documentsHeading}</h2>
        {view.documents.length === 0 ? (
          <p className="text-sm text-ink-soft">{t.empty}</p>
        ) : (
          <PortalDocumentTable documents={view.documents} token={token} lang={lang} />
        )}
      </section>

      <footer className="space-y-1 text-xs text-ink-muted">
        <p>{t.expiresNotice(formatDocDate(view.expiresAt, lang))}</p>
        <p>{t.privacy}</p>
      </footer>
    </div>
  );
}
