import { AllowedLink } from "@/components/auth/AllowedLink";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { ConnectBankWizard, type ConnectWay } from "@/components/bank-fetch/ConnectBankWizard";
import { FeedConnectionCard } from "@/components/bank-fetch/FeedConnectionCard";
import { loadClientConnections } from "@/components/bank-fetch/bank-fetch-core";
import { connectionStateText, formatDateTime } from "@/components/bank-fetch/bank-fetch-ui";
import { loadConnectState } from "@/components/bank-fetch/connect-state";
import { loadFeedConnections } from "@/components/bank-fetch/feed-core";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { buttonClass } from "@/components/ui/Button";
import { dbInternal } from "@/lib/db";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const WAY_PARAM: Record<string, ConnectWay> = { paypal: "paypal", datei: "file" };

/** „Konto verbinden“: oben, was schon verbunden ist, darunter der Assistent fuer ein weiteres Konto. */
export default async function ConnectBankPage({ searchParams }: { searchParams: Promise<{ weg?: string }> }) {
  const { weg } = await searchParams;
  const org = await getActiveOrg();
  const [state, feeds, direct, any] = await Promise.all([
    loadConnectState(org.id),
    loadFeedConnections(org.id),
    loadClientConnections(org.id),
    dbInternal.bankTransaction.findFirst({ where: { orgId: org.id }, select: { id: true } }),
  ]);
  const connected = feeds.length + direct.length > 0;
  return (
    <PageContainer width="wide">
      <div className="space-y-6">
        <PageHeader title="Konto verbinden" subtitle="Bankkonten und PayPal anschließen, damit die Umsätze hier ankommen." backHref="/bankabgleich" backLabel="Bank" />
        {connected ? (
          <section id="verbunden" aria-label="Verbundene Konten" className="max-w-3xl scroll-mt-20 space-y-4">
            <h2 className="text-lg font-semibold text-ink">Verbunden</h2>
            {feeds.map((c) => (
              <FeedConnectionCard key={`${c.id}-${c.accounts.map((a) => `${a.id}${a.selected}`).join()}`} connection={c} />
            ))}
            {direct.map((c) => (
              <article key={c.id} aria-label={c.label} className="flex flex-wrap items-center justify-between gap-3 card p-4 text-sm sm:p-5">
                <div className="min-w-0">
                  <h3 className="font-semibold text-ink">{c.label}</h3>
                  <p className="text-xs text-ink-muted">
                    Direkt bei der Bank · {connectionStateText(c.state)}
                    {c.lastSuccessAt ? ` · zuletzt abgerufen ${formatDateTime(c.lastSuccessAt)}` : ""}
                  </p>
                </div>
                <IfAllowed href="/einstellungen/kontoabruf">
                  <AllowedLink hide href="/einstellungen/kontoabruf" className={buttonClass("secondary", "sm")}>
                    Verwalten
                  </AllowedLink>
                </IfAllowed>
              </article>
            ))}
            <h2 className="pt-4 text-lg font-semibold text-ink">Weiteres Konto verbinden</h2>
          </section>
        ) : null}
        <ConnectBankWizard key={weg ?? ""} state={state} empty={any === null} initialWay={weg === undefined ? undefined : WAY_PARAM[weg]} />
      </div>
    </PageContainer>
  );
}
