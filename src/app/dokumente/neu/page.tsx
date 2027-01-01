import { getActiveOrg } from "@/lib/org";
import { DocumentEditor } from "@/components/editor/DocumentEditor";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { loadEditorCustomerBootstrap } from "@/domain/customer/lookup";
import { loadDocumentSettings } from "@/domain/document/settings";
import { listLayouts } from "@/lib/pdf/layouts/registry";
import { projectOptions } from "@/domain/project/manage";
import { emptyDraft } from "@/lib/editor/draft";
import { effectiveTaxScheme } from "@/lib/small-business";
import { loadEditorProducts } from "@/domain/product/lookup";

export const dynamic = "force-dynamic";

export default async function NeuesDokumentPage({ searchParams }: { searchParams: Promise<{ projekt?: string }> }) {
  // `?projekt=` (Projektseite) belegt Projekt und dessen Kunden vor.
  const { projekt } = await searchParams;
  let orgId: string;
  let taxScheme: ReturnType<typeof effectiveTaxScheme>;
  try {
    const org = await getActiveOrg();
    orgId = org.id;
    taxScheme = effectiveTaxScheme(org);
  } catch {
    return <NeedOrgNotice />;
  }

  const projects = await projectOptions(orgId);
  const project = projects.find((p) => p.id === projekt);
  const [products, documentSettings, { customers, contacts, addresses }] = await Promise.all([
    loadEditorProducts(orgId),
    loadDocumentSettings(orgId),
    // Ohne Projekt ist kein Kunde vorbelegt: der Editor sucht Kunden serverseitig.
    loadEditorCustomerBootstrap(orgId, project?.customerId, false),
  ]);
  const customer = customers[0];
  const initial = project
    ? emptyDraft("DOCUMENT", {
        customerId: customer?.id ?? "",
        projectId: project.id,
        taxScheme,
        currency: customer?.defaultCurrency ?? "",
        language: customer?.language === "en" ? "en" : "",
        allowedTaxRates: documentSettings.taxRates,
      })
    : undefined;

  return (
    <DocumentEditor
      mode="DOCUMENT"
      initial={initial}
      customers={customers}
      contacts={contacts}
      addresses={addresses}
      products={products}
      taxRates={documentSettings.taxRates}
      defaultTaxScheme={taxScheme}
      defaultCurrency={documentSettings.defaultCurrency}
      layouts={listLayouts()}
      projects={projects}
      offerLastDocument={documentSettings.offerLastDocument}
      backHref="/dokumente"
      title="Neues Dokument"
    />
  );
}
