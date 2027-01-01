import { notFound, redirect } from "next/navigation";
import { getActiveOrg } from "@/lib/org";
import { dbInternal } from "@/lib/db";
import { DocumentEditor } from "@/components/editor/DocumentEditor";
import { draftFromDocument } from "@/lib/editor/draft";
import { documentInitial } from "@/lib/editor/initial";
import { loadEditorCustomerBootstrap } from "@/domain/customer/lookup";
import { loadDocumentSettings } from "@/domain/document/settings";
import { listAttachments } from "@/domain/attachment/manage";
import { loadPrintSettings, effectivePrintOptions } from "@/domain/settings/print";
import { printOptionsOverrideSchema } from "@/schemas";
import { listLayouts } from "@/lib/pdf/layouts/registry";
import { projectOptions } from "@/domain/project/manage";
import { effectiveTaxScheme } from "@/lib/small-business";
import { loadEditorProducts } from "@/domain/product/lookup";

export const dynamic = "force-dynamic";

export default async function BearbeitenPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();

  const q = await dbInternal.quote.findFirst({
    where: { id, orgId: org.id },
    include: { lines: { orderBy: { position: "asc" } } },
  });
  if (!q) notFound();
  if (q.status !== "DRAFT") redirect(`/dokumente/${id}`);

  const [bootstrap, products, attachments, documentSettings, projects] = await Promise.all([
    // Nur der Kunde des Entwurfs (auch archiviert) samt Kontakten/Adressen.
    loadEditorCustomerBootstrap(org.id, q.customerId, true),
    loadEditorProducts(org.id),
    listAttachments(org.id, "QUOTE", q.id),
    loadDocumentSettings(org.id),
    projectOptions(org.id, q.projectId),
  ]);

  const { customers, contacts, addresses } = bootstrap;

  const printSettings = await loadPrintSettings(org.id);
  const effectivePrint = effectivePrintOptions(printSettings, q.printOptionsJson);
  let printOverride: ReturnType<typeof printOptionsOverrideSchema.parse> = {};
  try {
    printOverride = printOptionsOverrideSchema.parse(q.printOptionsJson ? JSON.parse(q.printOptionsJson) : {});
  } catch {
    printOverride = {};
  }

  return (
    <DocumentEditor
      mode="DOCUMENT"
      initial={draftFromDocument(documentInitial(q), documentSettings.taxRates)}
      customers={customers}
      products={products}
      taxRates={documentSettings.taxRates}
      defaultTaxScheme={effectiveTaxScheme(org)}
      defaultCurrency={documentSettings.defaultCurrency}
      contacts={contacts}
      addresses={addresses}
      layouts={listLayouts()}
      projects={projects}
      effectivePrintOptions={effectivePrint}
      printOverride={printOverride}
      attachments={attachments.map((a) => ({ id: a.id, filename: a.filename, mime: a.mime, sizeBytes: a.sizeBytes }))}
      backHref={`/dokumente/${id}`}
      title="Entwurf bearbeiten"
    />
  );
}
