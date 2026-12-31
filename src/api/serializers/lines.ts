import "../openapi-zod-init"; // Fix-Runde 1: MUSS vor jedem z.object()-Aufruf hier stehen
import type { QuoteLine, InvoiceLine, DeliveryNoteLine } from "@/generated/prisma/client";
import { z } from "zod";

export function serializeQuoteLine(l: QuoteLine) {
  return {
    id: l.id,
    position: l.position,
    lineType: l.lineType,
    productId: l.productId,
    description: l.description,
    descriptionLong: l.descriptionLong,
    articleNumber: l.articleNumber,
    quantityMilli: l.quantityMilli,
    unit: l.unit,
    unitNetPriceCents: l.unitNetPriceCents,
    unitNetPriceMilliCents: l.unitNetPriceMilliCents,
    taxRate: l.taxRate,
    taxCategory: l.taxCategory,
    discountPermille: l.discountPermille,
    discountCents: l.discountCents,
    lineNetCents: l.lineNetCents,
    ossCategory: l.ossCategory,
  };
}

export function serializeInvoiceLine(l: InvoiceLine) {
  return {
    id: l.id,
    position: l.position,
    lineType: l.lineType,
    productId: l.productId,
    description: l.description,
    descriptionLong: l.descriptionLong,
    articleNumber: l.articleNumber,
    quantityMilli: l.quantityMilli,
    unit: l.unit,
    unitNetPriceCents: l.unitNetPriceCents,
    unitNetPriceMilliCents: l.unitNetPriceMilliCents,
    taxRate: l.taxRate,
    taxCategory: l.taxCategory,
    discountPermille: l.discountPermille,
    discountCents: l.discountCents,
    lineNetCents: l.lineNetCents,
    servicePeriodStart: l.servicePeriodStart ? l.servicePeriodStart.toISOString() : null,
    servicePeriodEnd: l.servicePeriodEnd ? l.servicePeriodEnd.toISOString() : null,
    ossCategory: l.ossCategory,
    recurringInvoiceId: l.recurringInvoiceId,
  };
}

export function serializeDeliveryNoteLine(l: DeliveryNoteLine) {
  return {
    id: l.id,
    position: l.position,
    sourceType: l.sourceType,
    sourceId: l.sourceId,
    sourceLineId: l.sourceLineId,
    productId: l.productId,
    description: l.description,
    articleNumber: l.articleNumber,
    quantityMilli: l.quantityMilli,
    unit: l.unit,
    unitNetPriceCents: l.unitNetPriceCents,
    taxRate: l.taxRate,
  };
}


/**
 * OpenAPI-Response-Schemas (Phase 10, Task 4) fuer embed=lines — aus serializeQuoteLine/
 * serializeInvoiceLine/serializeDeliveryNoteLine abgeleitet.
 */
export const quoteLineSchema = z.object({
  id: z.string(),
  position: z.number().int(),
  lineType: z.string(),
  productId: z.string().nullable(),
  description: z.string(),
  descriptionLong: z.string().nullable(),
  articleNumber: z.string().nullable(),
  quantityMilli: z.number().int(),
  unit: z.string(),
  unitNetPriceCents: z.number().int(),
  unitNetPriceMilliCents: z.number().int().nullable(),
  taxRate: z.number().describe("Steuersatz in Prozent, bis zu 2 Nachkommastellen (z. B. 25.5)"),
  taxCategory: z.string(),
  discountPermille: z.number().int(),
  discountCents: z.number().int(),
  lineNetCents: z.number().int(),
  ossCategory: z.string().nullable(),
});

export const invoiceLineSchema = quoteLineSchema.extend({
  servicePeriodStart: z.string().nullable(),
  servicePeriodEnd: z.string().nullable(),
  recurringInvoiceId: z.string().nullable().describe("Herkunft der Position bei Sammelrechnungen: Id des Abos, aus dem der Block stammt."),
});

export const deliveryNoteLineSchema = z.object({
  id: z.string(),
  position: z.number().int(),
  sourceType: z.string().nullable(),
  sourceId: z.string().nullable(),
  sourceLineId: z.string().nullable(),
  productId: z.string().nullable(),
  description: z.string(),
  articleNumber: z.string().nullable(),
  quantityMilli: z.number().int(),
  unit: z.string(),
  unitNetPriceCents: z.number().int().nullable(),
  taxRate: z.number().nullable().describe("Steuersatz in Prozent, bis zu 2 Nachkommastellen (z. B. 25.5)"),
});
