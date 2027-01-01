import { AllowedLink } from "@/components/auth/AllowedLink";
import { notFound } from "next/navigation";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { BookingPanel } from "@/components/stock/BookingPanel";
import { ArchiveLocationForm, LocationForm } from "@/components/stock/LocationForms";
import { StockTabs } from "@/components/stock/StockTabs";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { NotFoundError } from "@/domain/errors";
import { getLocation, listLocations, locationContents } from "@/domain/stock/locations";
import { productStockPath } from "@/domain/stock/scan";
import { fromMilli } from "@/lib/editor/parse";
import { getActiveOrg } from "@/lib/org";
import { unitLabel } from "@/lib/units";

export const dynamic = "force-dynamic";

/** Ziel des QR-Codes am Regal: was liegt hier, und buchen mit vorgewaehltem Ort. */
export default async function LagerortPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, org] = await Promise.all([params, getActiveOrg()]);
  const location = await getLocation(org.id, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const [contents, locations] = await Promise.all([locationContents(org.id, id), listLocations(org.id)]);

  return (
    <PageContainer width="form">
      <div className="space-y-5">
        <StockTabs active="orte" locationId={location.isArchived ? undefined : id} />
        <PageHeader
          title={location.name}
          subtitle={[location.code, location.note, location.isArchived ? "archiviert" : null].filter(Boolean).join(" · ")}
          actions={
            <AllowedLink hide href={`/lager/etiketten?ort=${id}`} className={buttonClass("secondary", "sm")}>
              Etikett drucken
            </AllowedLink>
          }
        />
        {!location.isArchived && (
          <Card>
            <BookingPanel locations={locations.map((l) => ({ id: l.id, name: l.name, code: l.code }))} locationId={id} />
          </Card>
        )}
        <Card title="Hier liegt">
          {contents.length === 0 ? (
            <p className="text-sm text-ink-soft">Nichts.</p>
          ) : (
            <ul className="divide-y divide-rule">
              {contents.map((c) => (
                <li key={c.id}>
                  <AllowedLink prefetch={false} href={`${productStockPath(c.id)}?ort=${id}`} className="flex min-h-12 items-center justify-between gap-3 py-2 hover:bg-well">
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="font-medium text-pen">{c.name}</span>
                      {c.articleNumber && <span className="ml-2 text-[0.8125rem] text-ink-muted">{c.articleNumber}</span>}
                    </span>
                    <span className={`tabular shrink-0 font-medium ${c.milli < 0 ? "text-stamp" : ""}`}>
                      {fromMilli(c.milli)} {unitLabel(c.unit)}
                    </span>
                  </AllowedLink>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <details>
            <summary className="cursor-pointer text-sm font-medium text-ink-soft">Lagerort ändern</summary>
            <div className="mt-4 space-y-5">
              <LocationForm key={location.updatedAt.getTime()} location={location} />
              <ArchiveLocationForm location={location} />
            </div>
          </details>
        </Card>
      </div>
    </PageContainer>
  );
}
