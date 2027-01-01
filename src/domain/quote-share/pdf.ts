/** PDF eines Angebots oder einer Auftragsbestaetigung fuer den Kunden (Annahme-Link und Kundenportal). */
import { buildDocEInvoiceData } from "@/domain/document/pdf-data";
import { invoiceTypeToLayoutDocType } from "@/domain/settings/layout";
import { loadPdfTheme } from "@/domain/settings/theme";
import { renderInvoicePdf } from "@/lib/pdf/invoice-pdf";
import type { ResolvedQuote } from "@/domain/quote-share/link";

export async function renderOfferPdf(quote: ResolvedQuote): Promise<{ bytes: Uint8Array; filename: string }> {
  const theme = await loadPdfTheme(quote.orgId, quote.printOptionsJson, invoiceTypeToLayoutDocType(quote.kind), { issued: quote.status !== "DRAFT" });
  const bytes = await renderInvoicePdf(buildDocEInvoiceData(quote), theme);
  return { bytes: new Uint8Array(bytes), filename: `${(quote.number ?? "angebot").replace(/[^A-Za-z0-9._-]/g, "_")}.pdf` };
}
