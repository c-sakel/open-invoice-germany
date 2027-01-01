import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { getActiveOrg } from "@/lib/org";
import { loadDocumentSettings } from "@/domain/document/settings";
import { effectiveTaxScheme } from "@/lib/small-business";
import { ProductForm } from "@/components/forms/ProductForm";
import { ProductStock } from "@/components/stock/ProductStock";
import { Card } from "@/components/ui/Card";
import { listLocations } from "@/domain/stock/locations";
import { productStockView } from "@/domain/stock/views";
import { PageContainer } from "@/components/PageContainer";

export const dynamic = "force-dynamic";

export default async function ProduktBearbeitenPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();
  const product = await prisma.product.findFirst({ where: { id, orgId: org.id } });
  if (!product) notFound();
  const [{ taxRates }, stock, locations] = await Promise.all([loadDocumentSettings(org.id), product.trackStock ? productStockView(org.id, id) : null, listLocations(org.id)]);

  return (
    <PageContainer width="form">
      <div className="space-y-6">
        <div className="flex flex-col items-start gap-0.5">
          <Link href="/produkte" className="text-sm text-ink-muted hover:text-ink">
            ← Produkte
          </Link>
          <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Produkt bearbeiten</h1>
        </div>
        {stock && (
          <Card
            title="Lagerbestand"
            action={
              <Link href={`/lager/etiketten?artikel=${id}`} className="text-sm font-medium text-pen hover:underline">
                Etikett drucken
              </Link>
            }
          >
            <ProductStock view={stock} />
          </Card>
        )}
        <ProductForm product={product} taxRates={taxRates} smallBusiness={effectiveTaxScheme(org) === "KLEINUNTERNEHMER"} locations={locations} />
      </div>
    </PageContainer>
  );
}
