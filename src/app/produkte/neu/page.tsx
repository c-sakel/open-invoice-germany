import Link from "next/link";
import { dbInternal } from "@/lib/db";
import { loadDocumentSettings } from "@/domain/document/settings";
import { listLocations } from "@/domain/stock/locations";
import { effectiveTaxScheme } from "@/lib/small-business";
import { ProductForm } from "@/components/forms/ProductForm";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageContainer } from "@/components/PageContainer";

export const dynamic = "force-dynamic";

export default async function NeuesProduktPage() {
  const org = await dbInternal.organization.findFirst({ select: { id: true, smallBusiness: true, defaultTaxScheme: true } });
  if (!org) return <NeedOrgNotice />;
  const [{ taxRates }, locations] = await Promise.all([loadDocumentSettings(org.id), listLocations(org.id)]);

  return (
    <PageContainer width="form">
      <div className="space-y-6">
        <div className="flex flex-col items-start gap-0.5">
          <Link href="/produkte" className="text-sm text-ink-muted hover:text-ink">
            ← Produkte
          </Link>
          <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Neues Produkt</h1>
        </div>
        <ProductForm taxRates={taxRates} smallBusiness={effectiveTaxScheme(org) === "KLEINUNTERNEHMER"} locations={locations} />
      </div>
    </PageContainer>
  );
}
