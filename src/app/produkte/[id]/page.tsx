import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { getActiveOrg } from "@/lib/org";
import { loadDocumentSettings } from "@/domain/document/settings";
import { effectiveTaxScheme } from "@/lib/small-business";
import { ProductForm } from "@/components/forms/ProductForm";
import { PageContainer } from "@/components/PageContainer";

export const dynamic = "force-dynamic";

export default async function ProduktBearbeitenPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();
  const product = await prisma.product.findFirst({ where: { id, orgId: org.id } });
  if (!product) notFound();
  const { taxRates } = await loadDocumentSettings(org.id);

  return (
    <PageContainer width="form">
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <Link href="/produkte" className="text-sm text-ink-muted hover:text-ink">
            ← Produkte
          </Link>
          <h1 className="text-2xl font-bold tracking-tight">Produkt bearbeiten</h1>
        </div>
        <ProductForm product={product} taxRates={taxRates} smallBusiness={effectiveTaxScheme(org) === "KLEINUNTERNEHMER"} />
      </div>
    </PageContainer>
  );
}
