import { PRODUCT_OPTIONS_LIMIT } from "@/lib/editor/constants";
import Link from "next/link";
import { notFound } from "next/navigation";
import { dbInternal } from "@/lib/db";
import { getActiveOrg } from "@/lib/org";
import { loadDocumentSettings } from "@/domain/document/settings";
import { NewRecurringForm, type RecurringInitialValues } from "@/components/NewRecurringForm";
import { fromPrice } from "@/lib/editor/parse";
import { EDITOR_PRODUCT_SELECT } from "@/domain/product/lookup";

export const dynamic = "force-dynamic";

function toDateInput(d: Date | null): string {
  return d ? d.toISOString().slice(0, 10) : "";
}

/** Fix-Runde 1 (Koordinator, Abo-Bearbeiten-UI): `/abos/[id]/bearbeiten` — reine
 *  Kopf-/Positionsaenderung eines bestehenden Abos, kein Kundenwechsel (siehe
 *  NewRecurringForm mode="edit" und updateRecurringSchema). */
export default async function AboBearbeitenPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();

  const rec = await dbInternal.recurringInvoice.findFirst({
    where: { id, orgId: org.id },
    include: { customer: { select: { name: true, email: true, invoiceEmail: true } }, lines: { orderBy: { position: "asc" } } },
  });
  if (!rec) notFound();

  const docSettings = await loadDocumentSettings(org.id);
  const products = await dbInternal.product.findMany({
    where: { orgId: org.id, isArchived: false },
    select: EDITOR_PRODUCT_SELECT,
    orderBy: { name: "asc" },
      take: PRODUCT_OPTIONS_LIMIT,
  });
  const emailTemplates = await dbInternal.emailTemplate.findMany({
    where: { orgId: org.id, docType: "INVOICE" },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });

  const initial: RecurringInitialValues = {
    title: rec.title,
    interval: rec.interval,
    intervalCount: rec.intervalCount,
    startDate: toDateInput(rec.startDate),
    billingTiming: rec.billingTiming === "ADVANCE" ? "ADVANCE" : "ARREARS",
    taxScheme: rec.taxScheme,
    nextRunDate: toDateInput(rec.nextRunDate),
    anchorDay: rec.anchorDay,
    issuedCount: rec.issuedCount,
    endDate: toDateInput(rec.endDate),
    maxRuns: rec.maxRuns != null ? String(rec.maxRuns) : "",
    paymentTermsDays: rec.paymentTermsDays,
    autoFinalize: rec.autoFinalize,
    autoSend: rec.autoSend,
    emailTemplateId: rec.emailTemplateId ?? "",
    showPeriodText: rec.showPeriodText,
    notes: rec.notes ?? "",
    currency: rec.currency,
    collectiveBilling: rec.collectiveBilling,
    invoiceHeading: rec.invoiceHeading ?? "",
    lines: rec.lines.map((l) => ({
      lineType: l.lineType as "ITEM" | "HEADING" | "TEXT" | "SUBTOTAL",
      description: l.description,
      descriptionLong: l.descriptionLong ?? "",
      articleNumber: l.articleNumber ?? "",
      quantity: (l.quantityMilli / 1000).toString(),
      unit: l.unit,
      price: fromPrice(l),
      taxRate: l.taxRate,
      taxCategory: l.taxCategory,
      discountPercent: (l.discountPermille / 10).toString(),
      discountAmount: (l.discountCents / 100).toFixed(2),
      ossCategory: l.ossCategory,
      productId: l.productId,
      recurringLineId: l.id,
      billing: l.billing === "USAGE" ? ("USAGE" as const) : ("FIXED" as const),
      usageUnitLabel: l.usageUnitLabel,
    })),
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Link href={`/abos/${id}`} className="text-sm text-ink-muted [overflow-wrap:anywhere] hover:text-ink">
          ←&nbsp;{rec.title}
        </Link>
        <h1 className="text-2xl font-bold tracking-tight">Abo bearbeiten</h1>
      </div>
      <NewRecurringForm
        mode="edit"
        recurringId={id}
        customerName={rec.customer.name}
        customerEmail={rec.customer.invoiceEmail?.trim() ? rec.customer.invoiceEmail : rec.customer.email}
        products={products}
        emailTemplates={emailTemplates}
        defaultAutoFinalize={docSettings.recurringAutoFinalizeDefault}
        defaultAutoSend={docSettings.recurringAutoSendDefault}
        defaultShowPeriodText={docSettings.recurringInsertPeriodText}
        taxRates={docSettings.taxRates}
        defaultCurrency={docSettings.defaultCurrency}
        initial={initial}
      />
    </div>
  );
}
