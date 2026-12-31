import { getActiveOrg } from "@/lib/org";
import { DocumentEditor } from "@/components/editor/DocumentEditor";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { loadEditorCustomerBootstrap } from "@/domain/customer/lookup";
import { loadDocumentSettings } from "@/domain/document/settings";
import { listLayouts } from "@/lib/pdf/layouts/registry";
import { effectiveTaxScheme } from "@/lib/small-business";
import { loadEditorProducts } from "@/domain/product/lookup";

export const dynamic = "force-dynamic";

export default async function NeuesDokumentPage() {
  let orgId: string;
  let taxScheme: ReturnType<typeof effectiveTaxScheme>;
  try {
    const org = await getActiveOrg();
    orgId = org.id;
    taxScheme = effectiveTaxScheme(org);
  } catch {
    return <NeedOrgNotice />;
  }

  const [products, documentSettings] = await Promise.all([
    loadEditorProducts(orgId),
    loadDocumentSettings(orgId),
  ]);
  // Kein Kunde vorbelegt: der Editor sucht Kunden serverseitig.
  const customers: Awaited<ReturnType<typeof loadEditorCustomerBootstrap>>["customers"] = [];

  return (
    <DocumentEditor
      mode="DOCUMENT"
      customers={customers}
      products={products}
      taxRates={documentSettings.taxRates}
      defaultTaxScheme={taxScheme}
      defaultCurrency={documentSettings.defaultCurrency}
      layouts={listLayouts()}
      offerLastDocument={documentSettings.offerLastDocument}
      backHref="/dokumente"
      title="Neues Dokument"
    />
  );
}
