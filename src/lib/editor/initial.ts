/**
 * Gespeicherter Entwurf (Datenbankzeile) -> Startwerte des Editors. Eine Quelle fuer die Bearbeiten-Seiten und fuer
 * die Antwort auf das Speichern ohne Navigation (`mergeSavedDraft`), damit nie ein Feld nur an einer Stelle fehlt.
 */
import { berlinDateKey } from "@/lib/berlin-time";
import type { Prisma } from "@/generated/prisma/client";
import { formatRate } from "@/domain/fx/decimal";
import type { DeliveryNoteInitialLike, DocumentInitialLike, InitialLineLike, InvoiceInitialLike } from "./draft";
import { fromPrice } from "./parse";

type InvoiceRow = Prisma.InvoiceGetPayload<{ include: { lines: true } }>;
type QuoteRow = Prisma.QuoteGetPayload<{ include: { lines: true } }>;
type DeliveryNoteRow = Prisma.DeliveryNoteGetPayload<{ include: { lines: true } }>;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Kalendertag eines Datumsfelds: reine Datumsangaben liegen auf UTC-Mitternacht. Beim Anlegen abgeleitete Werte
 * (Leistungsdatum/Faelligkeit aus dem Anlagezeitpunkt) tragen eine Uhrzeit; dort zaehlt der lokale Tag wie im PDF.
 */
function dayOf(d: Date | null): string {
  if (!d) return "";
  return d.getTime() % DAY_MS === 0 ? d.toISOString().slice(0, 10) : berlinDateKey(d);
}

function lineInitial(l: Omit<QuoteRow["lines"][number], "quoteId">): InitialLineLike {
  return {
    lineType: l.lineType as InitialLineLike["lineType"],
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
  };
}

export function invoiceInitial(inv: InvoiceRow): InvoiceInitialLike {
  return {
    id: inv.id,
    customerId: inv.customerId,
    taxScheme: inv.taxScheme,
    currency: inv.currency,
    language: inv.language,
    fxOverrideRate: inv.fxOverrideMicros ? formatRate(inv.fxOverrideMicros, "de-DE") : "",
    subject: inv.subject ?? "",
    orderNumber: inv.orderNumber ?? "",
    internalReference: inv.internalReference ?? "",
    costCenterId: inv.costCenterId ?? "",
    projectId: inv.projectId ?? "",
    buyerReference: inv.buyerReference ?? "",
    contactPersonId: inv.contactPersonId ?? "",
    billingAddressId: inv.billingAddressId ?? "",
    shippingAddressId: inv.shippingAddressId ?? "",
    // `issueDate` ist ein echter Zeitstempel: derselbe Kalendertag wie im PDF (Berliner Tag).
    issueDate: berlinDateKey(inv.issueDate),
    deliveryStart: dayOf(inv.deliveryStart),
    deliveryEnd: dayOf(inv.deliveryEnd),
    deliveryDate: dayOf(inv.deliveryDate),
    dueDate: dayOf(inv.dueDate),
    notes: inv.notes ?? "",
    internalNotes: inv.internalNotes ?? "",
    consumerRetentionHint: inv.consumerRetentionHint,
    consumerDefaultNotice: inv.consumerDefaultNotice,
    paymentTerms: inv.paymentTerms ?? "",
    paymentMethodId: inv.paymentMethodId ?? "",
    cardPanTruncated: inv.cardPanTruncated ?? "",
    cardNetwork: inv.cardNetwork ?? "",
    cardHolderName: inv.cardHolderName ?? "",
    headerText: inv.headerText ?? "",
    footerText: inv.footerText ?? "",
    documentDiscountPercent: (inv.documentDiscountPermille / 10).toString(),
    documentDiscountAmount: (inv.documentDiscountCents / 100).toFixed(2),
    documentChargePercent: (inv.documentChargePermille / 10).toString(),
    documentChargeAmount: (inv.documentChargeCents / 100).toFixed(2),
    documentChargeReason: inv.documentChargeReason ?? "",
    skonto1Percent: inv.skonto1Permille ? (inv.skonto1Permille / 10).toString() : "",
    skonto1Days: inv.skonto1Days ? inv.skonto1Days.toString() : "",
    skonto2Percent: inv.skonto2Permille ? (inv.skonto2Permille / 10).toString() : "",
    skonto2Days: inv.skonto2Days ? inv.skonto2Days.toString() : "",
    lines: inv.lines.map((l) => ({
      ...lineInitial(l),
      productId: l.productId,
      servicePeriodStart: dayOf(l.servicePeriodStart),
      servicePeriodEnd: dayOf(l.servicePeriodEnd),
      recurringInvoiceId: l.recurringInvoiceId,
    })),
  };
}

export function documentInitial(q: QuoteRow): DocumentInitialLike {
  return {
    id: q.id,
    kind: q.kind,
    taxScheme: q.taxScheme,
    currency: q.currency,
    language: q.language,
    customerId: q.customerId,
    subject: q.subject ?? "",
    customerReference: q.customerReference ?? "",
    projectId: q.projectId ?? "",
    contactPersonId: q.contactPersonId ?? "",
    billingAddressId: q.billingAddressId ?? "",
    validUntil: dayOf(q.validUntil),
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
    lines: q.lines.map(lineInitial),
  };
}

export function deliveryNoteInitial(dn: DeliveryNoteRow): DeliveryNoteInitialLike {
  return {
    id: dn.id,
    customerId: dn.customerId,
    language: dn.language,
    contactPersonId: dn.contactPersonId ?? "",
    shippingAddressId: dn.shippingAddressId ?? "",
    deliveryDate: dayOf(dn.deliveryDate),
    shippingDate: dayOf(dn.shippingDate),
    headerText: dn.headerText ?? "",
    footerText: dn.footerText ?? "",
    notes: dn.notes ?? "",
    internalNotes: dn.internalNotes ?? "",
    showPrices: dn.showPrices,
    showTax: dn.showTax,
    showArticleNumber: dn.showArticleNumber,
    showDescription: dn.showDescription,
    showDeliveryAddress: dn.showDeliveryAddress,
    lines: dn.lines.map((l) => ({
      description: l.description,
      articleNumber: l.articleNumber ?? "",
      productId: l.productId,
      quantity: (l.quantityMilli / 1000).toString(),
      unit: l.unit,
      price: l.unitNetPriceCents === null ? "" : (l.unitNetPriceCents / 100).toFixed(2),
      taxRate: l.taxRate,
      source:
        (l.sourceType === "QUOTE" || l.sourceType === "INVOICE") && l.sourceId && l.sourceLineId
          ? { type: l.sourceType, id: l.sourceId, lineId: l.sourceLineId }
          : null,
    })),
  };
}
