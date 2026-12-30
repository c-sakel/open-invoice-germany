import { PRODUCT_OPTIONS_LIMIT } from "@/lib/editor/constants";
import { notFound, redirect } from "next/navigation";
import { getActiveOrg } from "@/lib/org";
import { dbInternal } from "@/lib/db";
import { DocumentEditor } from "@/components/editor/DocumentEditor";
import { draftFromDocument, type DocumentInitialLike } from "@/lib/editor/draft";
import { loadEditorCustomerBootstrap } from "@/domain/customer/lookup";
import { loadDocumentSettings } from "@/domain/document/settings";
import { listAttachments } from "@/domain/attachment/manage";
import { loadPrintSettings, effectivePrintOptions } from "@/domain/settings/print";
import { printOptionsOverrideSchema } from "@/schemas";
import { listLayouts } from "@/lib/pdf/layouts/registry";
import { fromPrice } from "@/lib/editor/parse";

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

  const [bootstrap, products, attachments, documentSettings] = await Promise.all([
    // Nur der Kunde des Entwurfs (auch archiviert) samt Kontakten/Adressen.
    loadEditorCustomerBootstrap(org.id, q.customerId, true),
    dbInternal.product.findMany({
      where: { orgId: org.id, isArchived: false },
      select: { id: true, name: true, unit: true, netPriceCents: true, priceIncludesTax: true, taxRate: true, articleNumber: true },
      orderBy: { name: "asc" },
      take: PRODUCT_OPTIONS_LIMIT,
    }),
    listAttachments(org.id, "QUOTE", q.id),
    loadDocumentSettings(org.id),
  ]);

  const { customers, contacts, addresses } = bootstrap;

  const documentInitial: DocumentInitialLike = {
    id: q.id,
    kind: q.kind,
    taxScheme: q.taxScheme,
    currency: q.currency,
    language: q.language,
    customerId: q.customerId,
    subject: q.subject ?? "",
    customerReference: q.customerReference ?? "",
    contactPersonId: q.contactPersonId ?? "",
    billingAddressId: q.billingAddressId ?? "",
    validUntil: q.validUntil ? q.validUntil.toISOString().slice(0, 10) : "",
    headerText: q.headerText ?? "",
    footerText: q.footerText ?? "",
    deliveryTerms: q.deliveryTerms ?? "",
    paymentTerms: q.paymentTerms ?? "",
    notes: q.notes ?? "",
    internalNotes: q.internalNotes ?? "",
    documentDiscountPercent: (q.documentDiscountPermille / 10).toString(),
    documentDiscountAmount: (q.documentDiscountCents / 100).toFixed(2),
    documentChargePercent: (q.documentChargePermille / 10).toString(),
    documentChargeAmount: (q.documentChargeCents / 100).toFixed(2),
    documentChargeReason: q.documentChargeReason ?? "",
    lines: q.lines.map((l) => ({
      lineType: l.lineType as "ITEM" | "HEADING" | "TEXT" | "SUBTOTAL",
      description: l.description,
      descriptionLong: l.descriptionLong ?? "",
      articleNumber: l.articleNumber ?? "",
      quantity: (l.quantityMilli / 1000).toString(),
      unit: l.unit,
      price: fromPrice(l),
      taxRate: l.taxRate,
      discountPercent: (l.discountPermille / 10).toString(),
      discountAmount: (l.discountCents / 100).toFixed(2),
      ossCategory: l.ossCategory,
    })),
  };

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
      initial={draftFromDocument(documentInitial, documentSettings.taxRates)}
      customers={customers}
      products={products}
      taxRates={documentSettings.taxRates}
      defaultCurrency={documentSettings.defaultCurrency}
      contacts={contacts}
      addresses={addresses}
      layouts={listLayouts()}
      effectivePrintOptions={effectivePrint}
      printOverride={printOverride}
      attachments={attachments.map((a) => ({ id: a.id, filename: a.filename, mime: a.mime, sizeBytes: a.sizeBytes }))}
      backHref={`/dokumente/${id}`}
      title="Entwurf bearbeiten"
    />
  );
}
