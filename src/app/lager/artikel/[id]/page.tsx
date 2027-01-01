import { AllowedLink } from "@/components/auth/AllowedLink";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { ProductStock } from "@/components/stock/ProductStock";
import { StartTracking } from "@/components/stock/StartTracking";
import { StockTabs } from "@/components/stock/StockTabs";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { NotFoundError } from "@/domain/errors";
import { productStockView } from "@/domain/stock/views";
import { getActiveOrg } from "@/lib/org";
import { searchParam } from "@/schemas/list-search";

export const dynamic = "force-dynamic";

/** Ziel des QR-Codes auf dem Artikeletikett. `?ort=` waehlt den Lagerort vor, von dem man kommt. */
export default async function LagerArtikelPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ort?: string }> }) {
  const [{ id }, sp, org] = await Promise.all([params, searchParams, getActiveOrg()]);
  const view = await productStockView(org.id, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const wanted = searchParam(sp.ort);
  const locationId = view.locations.some((l) => l.id === wanted) ? wanted : null;

  return (
    <PageContainer width="form">
      <div className="space-y-5">
        <StockTabs active="bestand" locationId={locationId ?? undefined} />
        <PageHeader
          title={view.product.name}
          subtitle={view.product.articleNumber ?? undefined}
          actions={
            <>
              <Link href={`/lager/etiketten?artikel=${id}`} className={buttonClass("secondary", "sm")}>
                Etikett drucken
              </Link>
              <AllowedLink hide href={`/produkte/${id}`} className={buttonClass("quiet", "sm")}>
                Artikel bearbeiten
              </AllowedLink>
            </>
          }
        />
        <Card>{view.product.trackStock ? <ProductStock view={view} locationId={locationId} /> : <StartTracking productId={id} />}</Card>
      </div>
    </PageContainer>
  );
}
