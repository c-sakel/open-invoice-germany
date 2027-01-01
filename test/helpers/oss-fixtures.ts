/** Fixtures zum One-Stop-Shop: Privatkunden in EU-Ländern und Rechnungen mit dem Steuersatz ihres Landes. Fiktive Daten. */
import { dbInternal } from "@/lib/db";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { invoiceInput, type PostingTestOrg } from "./posting-fixtures";

export async function privateCustomer(orgId: string, countryCode: string): Promise<string> {
  const c = await dbInternal.customer.create({
    data: { orgId, name: `Privat ${countryCode}`, addressLine1: "Teststraße 1", postalCode: "1000", city: "Teststadt", countryCode, type: "PRIVATE" },
    select: { id: true },
  });
  return c.id;
}

/** Steuersätze der Testländer freigeben (sonst lehnt schon das Anlegen der Rechnung sie ab). */
export async function allowEuRates(orgId: string): Promise<void> {
  const taxRatesJson = JSON.stringify([25.5, 22, 21, 20, 19, 7, 0]);
  await dbInternal.documentSettings.upsert({ where: { orgId }, create: { orgId, taxRatesJson }, update: { taxRatesJson }, select: { orgId: true } });
}

export interface OssInvoiceOptions {
  netCents?: number;
  ossCategory?: "GOODS_DISTANCE" | "ELECTRONIC_SERVICE";
  skonto?: boolean;
  /** Leistungstag, sonst der Rechnungstag. */
  delivery?: Date;
}

export async function ossInvoice(o: PostingTestOrg, countryCode: string, taxRate: number, issue: Date, opts: OssInvoiceOptions = {}): Promise<{ id: string; number: string; grossCents: number }> {
  const customerId = await privateCustomer(o.orgId, countryCode);
  const input = invoiceInput({ ...o, customerId }, issue, { netCents: opts.netCents, taxRate, skonto: opts.skonto });
  const draft = await createDraftInvoice(
    o.orgId,
    { ...input, deliveryDate: opts.delivery ?? issue, lines: input.lines.map((l) => ({ ...l, ...(opts.ossCategory ? { ossCategory: opts.ossCategory } : {}) })) },
    { now: issue },
  );
  const fin = await finalizeInvoice(draft.id, { now: issue, actor: "tester" });
  return { id: fin.id, number: fin.number ?? "", grossCents: fin.grossTotalCents };
}
