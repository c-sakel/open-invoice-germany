/**
 * Ausgabe-PDF einer Rechnung und ZIP mehrerer Rechnungen. Festgeschriebene Rechnungen kommen aus dem Belegarchiv
 * (Phase 16a), nur der Entwurf wird frisch gezeichnet.
 */
import { Writable } from "node:stream";
import { loadEInvoiceData } from "@/lib/einvoice/load";
import { renderInvoiceDocumentPdf } from "@/lib/einvoice/zugferd";
import { ZipWriter } from "@/lib/zip/writer";
import { loadPdfTheme } from "@/domain/settings/theme";
import { invoiceTypeToLayoutDocType } from "@/domain/settings/layout";
import { NotFoundError } from "@/domain/errors";
import { bulkSendPreviewSchema } from "@/schemas";
import { getArchivedInvoiceFile } from "./archive-read";

/** PDF samt Dateiname ohne Endung; `null` bei unbekannter oder fremder Rechnung. */
export async function invoiceOutputPdf(orgId: string, id: string): Promise<{ bytes: Uint8Array; stem: string } | null> {
  const loaded = await loadEInvoiceData(id);
  if (!loaded || loaded.invoice.orgId !== orgId) return null;
  const { invoice, data } = loaded;
  const bytes =
    invoice.status === "DRAFT"
      ? await renderInvoiceDocumentPdf(data, await loadPdfTheme(orgId, invoice.printOptionsJson, invoiceTypeToLayoutDocType(invoice.type), { issued: false }), invoice.status)
      : await getArchivedInvoiceFile(orgId, invoice.id, "PDF");
  const name = invoice.number ?? `entwurf-${invoice.id.slice(0, 8)}`;
  return { bytes, stem: name.replace(/[^A-Za-z0-9._-]/g, "_") }; // auch gegen Header-Injection
}

/** ZIP der ausgewaehlten Rechnungen (hoechstens 50, daher im Speicher). Unbekannte Ids fallen weg; bleibt nichts, NotFoundError. */
export async function invoicePdfZip(orgId: string, rawIds: string[]): Promise<{ bytes: Uint8Array; count: number }> {
  const ids = [...new Set(bulkSendPreviewSchema.parse({ ids: rawIds }).ids)];
  const chunks: Buffer[] = [];
  const zip = new ZipWriter(
    new Writable({
      write(chunk: Buffer, _enc, done) {
        chunks.push(chunk);
        done();
      },
    }),
  );
  const used = new Set<string>();
  for (const id of ids) {
    const pdf = await invoiceOutputPdf(orgId, id);
    if (!pdf) continue;
    let name = pdf.stem;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${pdf.stem}-${n}`;
    used.add(name.toLowerCase());
    await zip.addFile(`${name}.pdf`, Buffer.from(pdf.bytes));
  }
  if (used.size === 0) throw new NotFoundError("Rechnung nicht gefunden.");
  await zip.finish();
  return { bytes: new Uint8Array(Buffer.concat(chunks)), count: used.size };
}
