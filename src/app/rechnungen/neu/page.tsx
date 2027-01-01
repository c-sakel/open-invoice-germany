import { getActiveOrg } from "@/lib/org";
import { DocumentEditor } from "@/components/editor/DocumentEditor";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { listPaymentMethods } from "@/domain/payment-method/manage";
import { loadDocumentSettings } from "@/domain/document/settings";
import { listLayouts } from "@/lib/pdf/layouts/registry";
import { costCenterOptions } from "@/domain/cost-center/manage";
import { projectOptions } from "@/domain/project/manage";
import { loadEditorCustomerBootstrap } from "@/domain/customer/lookup";
import { emptyDraft } from "@/lib/editor/draft";
import { effectiveTaxScheme } from "@/lib/small-business";
import { loadEditorProducts } from "@/domain/product/lookup";

export const dynamic = "force-dynamic";

export default async function NewInvoicePage({ searchParams }: { searchParams: Promise<{ customerId?: string; projekt?: string }> }) {
  // Phase 13c, Task 4: "Neue Rechnung" aus der Belegseite eines Kunden (Kopfzeile,
  // Primaeraktion "bezahlt" -> "Neue Rechnung") verlinkt mit ?customerId= — belegt im
  // Editor-Draft nur den Empfaenger vor, kein automatisches Speichern. Ungueltige/fremde
  // IDs (der Kundenkontext wird org-gescoped geladen) werden stillschweigend
  // ignoriert statt einen Fehler zu zeigen — der Nutzer waehlt dann einfach selbst.
  // `?projekt=` (Projektseite) belegt Projekt und dessen Kunden vor.
  const { customerId, projekt } = await searchParams;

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
  const [products, paymentMethods, bootstrap, documentSettings, costCenters] = await Promise.all([
    loadEditorProducts(orgId),
    listPaymentMethods(orgId),
    // Nur der vorgewaehlte Kunde samt Kontakten/Adressen; archivierte werden ignoriert.
    loadEditorCustomerBootstrap(orgId, project?.customerId ?? customerId, false),
    loadDocumentSettings(orgId),
    costCenterOptions(orgId),
  ]);
  const { customers, contacts, addresses } = bootstrap;
  // SKONTO ist ein reiner Systemcode fuer die automatische Skontobuchung
  // (detectSkonto) — im Rechnungs-Editor nie manuell waehlbar.
  const paymentMethodOptions = paymentMethods
    .filter((m) => m.isActive && m.code !== "SKONTO")
    .map((m) => ({ id: m.id, name: m.name, paymentTermsDays: m.paymentTermsDays, untdidCode: m.untdidCode }));

  // Nur uebernehmen, wenn der Kunde tatsaechlich zu dieser Organisation gehoert (und
  // nicht archiviert ist) — dieselben Defaults wie der interne Fallback in DocumentEditor
  // (initial ?? emptyDraft(mode, { taxScheme, allowedTaxRates: taxRates, deliveryDateFollowsIssue:
  // autoDeliveryDate })), nur mit vorbelegtem customerId.
  // Kundenwaehrung (Kette Kunde > Einstellung > EUR) wird mit vorbelegt, damit die Anzeige
  // im Editor der spaeter gespeicherten Waehrung entspricht.
  const presetCustomer = customers[0];
  const initial = presetCustomer || project
    ? emptyDraft("INVOICE", {
        customerId: presetCustomer?.id ?? "",
        projectId: project?.id ?? "",
        taxScheme,
        currency: presetCustomer?.defaultCurrency ?? "",
        // Phase 16b: Sprache des vorgewaehlten Kunden (de/en) — der Pflichthinweis folgt ihr.
        language: presetCustomer?.language === "en" ? "en" : "",
        allowedTaxRates: documentSettings.taxRates,
        deliveryDateFollowsIssue: documentSettings.autoDeliveryDate,
      })
    : undefined;

  return (
    <DocumentEditor
      mode="INVOICE"
      initial={initial}
      customers={customers}
      products={products}
      taxRates={documentSettings.taxRates}
      defaultTaxScheme={taxScheme}
      defaultCurrency={documentSettings.defaultCurrency}
      paymentMethods={paymentMethodOptions}
      invoiceDueDays={documentSettings.invoiceDueDays}
      autoDeliveryDate={documentSettings.autoDeliveryDate}
      contacts={contacts}
      addresses={addresses}
      layouts={listLayouts()}
      costCenters={costCenters}
      projects={projects}
      offerLastDocument={documentSettings.offerLastDocument}
      backHref="/rechnungen"
      title="Neue Rechnung"
    />
  );
}
