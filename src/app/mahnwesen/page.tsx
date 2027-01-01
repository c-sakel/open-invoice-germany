import { AllowedLink } from "@/components/auth/AllowedLink";
import { PageHeader } from "@/components/PageHeader";
import { getActiveOrg } from "@/lib/org";
import { loadDunningOverview } from "@/domain/dunning/overview";
import { loadDunningSettings } from "@/domain/dunning/settings";
import { listPaymentMethods } from "@/domain/payment-method/manage";
import { OverviewWidgets } from "@/components/dunning/OverviewWidgets";
import { ListSearch } from "@/components/list/ListSearch";
import { listHref } from "@/lib/list-query";
import { searchParam } from "@/schemas/list-search";
import { Pagination } from "@/components/list/Pagination";
import { dunningPageSchema } from "@/schemas/dunning-page";
import { OverdueTable } from "@/components/dunning/OverdueTable";
import { loadPostalSettings } from "@/domain/postal/settings";
import { listPendingPostalDunnings } from "@/domain/postal/pending";
import { PendingPostalBatch } from "@/components/postal/PendingPostalBatch";
import { buttonClass } from "@/components/ui/Button";
import { chipClass } from "@/components/ui/chip";

export const dynamic = "force-dynamic";

// Task 4 (Facts): Seite rendert serverseitig, kein Client-Fetch fuer die Erstansicht —
// Filter kommen als GET-Query und lesen sich damit auch als Deep-Link/Lesezeichen.
export default async function MahnwesenPage({ searchParams }: { searchParams: Promise<{ q?: string; state?: string; customerId?: string; offset?: string }> }) {
  const { q: rawQ, state, customerId, offset: rawOffset } = await searchParams;
  const q = searchParam(rawQ);
  const parsedOffset = dunningPageSchema.safeParse({ offset: rawOffset });
  const offset = parsedOffset.success ? parsedOffset.data.offset : 0;
  const org = await getActiveOrg();

  const filter: { state?: "ACTIVE" | "PAUSED" | "STOPPED"; customerId?: string; offset?: number; q?: string } = { offset, ...(q ? { q } : {}) };
  if (state === "ACTIVE" || state === "PAUSED" || state === "STOPPED") filter.state = state;
  if (customerId) filter.customerId = customerId;
  const keep = { q, state: filter.state, customerId: filter.customerId };

  const [overview, settings, paymentMethodsRaw, postalSettings] = await Promise.all([
    loadDunningOverview(org.id, new Date(), filter),
    loadDunningSettings(org.id),
    listPaymentMethods(org.id),
    loadPostalSettings(org.id),
  ]);
  // "Post ausstehend" gibt es nur bei eingeschaltetem Postversand (sonst ist der Abschnitt gar nicht sichtbar).
  const pendingPost = postalSettings.enabled ? await listPendingPostalDunnings(org.id) : [];
  const paymentMethods = paymentMethodsRaw.filter((m) => m.isActive && m.code !== "SKONTO").map((m) => ({ code: m.code, name: m.name }));

  const rows = overview.rows.map((r) => ({
    ...r,
    dueDate: r.dueDate.toISOString(),
    nextDunningAt: r.nextDunningAt ? r.nextDunningAt.toISOString() : null,
    pausedUntil: r.pausedUntil ? r.pausedUntil.toISOString() : null,
    lastContactAt: r.lastContactAt ? r.lastContactAt.toISOString() : null,
  }));

  return (
    <div className="space-y-6">
      <PageHeader title="Mahnwesen" />

      {!settings.autoCreate && (
        <div className="rounded-md bg-seal-tint/12 px-3 py-2 text-sm text-seal">
          Automatische Erstellung ist aus — fällige Mahnungen werden nicht automatisch angelegt, nur manuell über die Rechnung.{" "}
          <AllowedLink href="/einstellungen/mahnwesen" className="font-medium underline">
            In den Einstellungen prüfen und aktivieren
          </AllowedLink>
          .
        </div>
      )}

      <OverviewWidgets widgets={overview.widgets} />

      <ListSearch basePath="/mahnwesen" q={q} placeholder="Suche nach Rechnungsnummer, Kunde…" keep={{ state: filter.state, customerId: filter.customerId }} />

      <nav aria-label="Mahnstatus" className="flex flex-wrap gap-2 text-sm">
        {(["ACTIVE", "PAUSED", "STOPPED"] as const).map((s) => (
          <a
            key={s}
            href={listHref("/mahnwesen", { ...keep, state: s })}
            aria-current={filter.state === s ? "true" : undefined}
            className={chipClass(filter.state === s)}
          >
            {s === "ACTIVE" ? "Aktiv" : s === "PAUSED" ? "Pausiert" : "Beendet"}
          </a>
        ))}
        {filter.state && (
          <a href={listHref("/mahnwesen", { ...keep, state: undefined })} className={buttonClass("secondary", "sm")}>
            Filter zurücksetzen
          </a>
        )}
      </nav>

      <OverdueTable rows={rows} paymentMethods={paymentMethods} emptyText={q || filter.state ? "Keine überfälligen Rechnungen zu dieser Suche oder diesem Filter." : undefined} />
      <Pagination basePath="/mahnwesen" searchParams={keep} total={overview.total} limit={overview.limit} offset={overview.offset} />

      {postalSettings.enabled && (
        <section id="post" className="scroll-mt-16 space-y-3">
          <h2 className="text-sm font-semibold text-ink">Post ausstehend ({pendingPost.length})</h2>
          {pendingPost.length === 0 ? (
            <p className="text-sm text-ink-muted">Keine Mahnungen warten auf den Postversand.</p>
          ) : (
            <>
              <p className="text-sm text-ink-soft">
                Diese Mahnungen sollen per Post versendet werden und warten auf Ihre Bestätigung. Die Vorschau zeigt Probleme und Gesamtkosten; erst danach wird versendet.
              </p>
              <ul className="space-y-1 card p-3 text-sm">
                {pendingPost.map((p) => (
                  <li key={p.dunningId} className="flex flex-wrap justify-between gap-2 border-t border-rule pt-1 first:border-t-0 first:pt-0">
                    <span>
                      <span className="font-medium">{p.number ?? "Mahnung"}</span> · {p.customerName}
                      {p.invoiceNumber ? ` · Rechnung ${p.invoiceNumber}` : ""}
                    </span>
                    <a href={`/api/dunnings/${p.dunningId}/pdf`} target="_blank" rel="noreferrer" className="text-pen hover:underline">
                      PDF
                    </a>
                  </li>
                ))}
              </ul>
              <PendingPostalBatch />
            </>
          )}
        </section>
      )}
    </div>
  );
}
