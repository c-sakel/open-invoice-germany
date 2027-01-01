import { notFound, redirect } from "next/navigation";
import { getActiveOrg } from "@/lib/org";
import { dbInternal } from "@/lib/db";
import { DocumentEditor } from "@/components/editor/DocumentEditor";
import { draftFromInvoice } from "@/lib/editor/draft";
import { invoiceInitial } from "@/lib/editor/initial";
import { listPaymentMethods } from "@/domain/payment-method/manage";
import { loadEditorCustomerBootstrap } from "@/domain/customer/lookup";
import { loadDocumentSettings } from "@/domain/document/settings";
import { listAttachments } from "@/domain/attachment/manage";
import { loadPrintSettings, effectivePrintOptions } from "@/domain/settings/print";
import { printOptionsOverrideSchema } from "@/schemas";
import { listLayouts } from "@/lib/pdf/layouts/registry";
import { costCenterOptions } from "@/domain/cost-center/manage";
import { projectOptions } from "@/domain/project/manage";
import { effectiveTaxScheme } from "@/lib/small-business";
import { loadEditorProducts } from "@/domain/product/lookup";

export const dynamic = "force-dynamic";

export default async function BearbeitenPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();

  const inv = await dbInternal.invoice.findFirst({
    where: { id, orgId: org.id },
    include: { lines: { orderBy: { position: "asc" } } },
  });
  if (!inv) notFound();
  // Nur Entwuerfe sind bearbeitbar (GoBD, Lastenheft 51).
  if (inv.status !== "DRAFT") redirect(`/rechnungen/${id}`);

  const [bootstrap, products, paymentMethods, attachments, documentSettings, costCenters, projects] = await Promise.all([
    // Nur der Kunde des Entwurfs (auch archiviert) samt Kontakten/Adressen.
    loadEditorCustomerBootstrap(org.id, inv.customerId, true),
    loadEditorProducts(org.id),
    listPaymentMethods(org.id),
    listAttachments(org.id, "INVOICE", inv.id),
    loadDocumentSettings(org.id),
    costCenterOptions(org.id, inv.costCenterId),
    projectOptions(org.id, inv.projectId),
  ]);

  const paymentMethodOptions = paymentMethods.filter((m) => m.isActive && m.code !== "SKONTO").map((m) => ({ id: m.id, name: m.name, paymentTermsDays: m.paymentTermsDays, untdidCode: m.untdidCode }));
  const { customers, contacts, addresses } = bootstrap;

  const printSettings = await loadPrintSettings(org.id);
  const effectivePrint = effectivePrintOptions(printSettings, inv.printOptionsJson);
  let printOverride: ReturnType<typeof printOptionsOverrideSchema.parse> = {};
  try {
    printOverride = printOptionsOverrideSchema.parse(inv.printOptionsJson ? JSON.parse(inv.printOptionsJson) : {});
  } catch {
    printOverride = {};
  }

  return (
    <DocumentEditor
      mode="INVOICE"
      initial={draftFromInvoice(invoiceInitial(inv), documentSettings.taxRates)}
      customers={customers}
      products={products}
      taxRates={documentSettings.taxRates}
      defaultTaxScheme={effectiveTaxScheme(org)}
      defaultCurrency={documentSettings.defaultCurrency}
      paymentMethods={paymentMethodOptions}
      contacts={contacts}
      addresses={addresses}
      layouts={listLayouts()}
      costCenters={costCenters}
      projects={projects}
      effectivePrintOptions={effectivePrint}
      printOverride={printOverride}
      attachments={attachments.map((a) => ({ id: a.id, filename: a.filename, mime: a.mime, sizeBytes: a.sizeBytes }))}
      backHref={`/rechnungen/${id}`}
      title="Rechnungsentwurf bearbeiten"
    />
  );
}
