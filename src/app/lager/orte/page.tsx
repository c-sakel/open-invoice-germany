import { AllowedLink } from "@/components/auth/AllowedLink";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { LocationForm, LocationSeriesForm } from "@/components/stock/LocationForms";
import { StockTabs } from "@/components/stock/StockTabs";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { listLocations, locationCounts } from "@/domain/stock/locations";
import { locationPath } from "@/domain/stock/scan";
import { getActiveOrg } from "@/lib/org";
import { searchParam } from "@/schemas/list-search";

export const dynamic = "force-dynamic";

export default async function LagerortePage({ searchParams }: { searchParams: Promise<{ archiviert?: string }> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const showArchived = searchParam((await searchParams).archiviert) === "1";
  const [all, counts] = await Promise.all([listLocations(org.id, { includeArchived: true }), locationCounts(org.id)]);
  const rows = all.filter((l) => showArchived || !l.isArchived);
  const archived = all.some((l) => l.isArchived);
  const summary = "cursor-pointer text-[0.9375rem] font-semibold text-ink";

  return (
    <div className="space-y-5">
      <PageHeader title="Lager" actions={rows.length > 0 && <AllowedLink hide href="/lager/etiketten?ort=alle" className={buttonClass("secondary")}>Etiketten für alle Orte</AllowedLink>} />
      <StockTabs active="orte" />
      {all.length === 0 && <p className="max-w-prose text-sm text-ink-soft">Lagerorte brauchst du nur, wenn Ware an mehreren Stellen liegt. Ohne Orte zählt einfach der Gesamtbestand.</p>}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card>
          <details open={all.length === 0}>
            <summary className={summary}>Neuer Lagerort</summary>
            <div className="mt-4"><LocationForm /></div>
          </details>
        </Card>
        <Card>
          <details>
            <summary className={summary}>Mehrere auf einmal</summary>
            <div className="mt-4"><LocationSeriesForm /></div>
          </details>
        </Card>
      </div>
      {rows.length > 0 && (
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3" aria-label="Lagerorte">
          {rows.map((l) => {
            const count = counts.get(l.id) ?? 0;
            return (
              <li key={l.id}>
                <AllowedLink prefetch={false} href={locationPath(l.id)} className="flex min-h-14 items-center justify-between gap-3 card px-4 py-2 hover:bg-well">
                  <span className="min-w-0">
                    <span className="block font-medium text-ink [overflow-wrap:anywhere]">{l.name}</span>
                    <span className="text-[0.8125rem] text-ink-muted">{l.code}{l.isArchived && " · archiviert"}</span>
                  </span>
                  <span className="shrink-0 text-sm text-ink-soft">{count === 0 ? "leer" : `${count} Artikel`}</span>
                </AllowedLink>
              </li>
            );
          })}
        </ul>
      )}
      {archived && (
        <AllowedLink href={showArchived ? "/lager/orte" : "/lager/orte?archiviert=1"} className="text-sm font-medium text-pen hover:underline">
          {showArchived ? "Archivierte ausblenden" : "Archivierte anzeigen"}
        </AllowedLink>
      )}
    </div>
  );
}
