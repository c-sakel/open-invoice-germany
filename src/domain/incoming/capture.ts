/**
 * Kameraaufnahme: mehrere JPEG-Seiten werden zu EINEM PDF zusammengesetzt, das als Original
 * (write-once, SHA-256, Dublettenschutz) angenommen wird. Die Einzelseiten werden nicht abgelegt;
 * ihre Pruefsummen stehen nur im Aenderungsprotokoll.
 */
import { createHash } from "node:crypto";
import { berlinDateKey } from "@/lib/berlin-time";
import { jpegSanitize } from "@/lib/images/jpeg-info";
import { jpegsToPdf } from "@/lib/images/jpeg-pdf";
import { detectContainer } from "./detect";
import type { DocType } from "./doc-type";
import { CaptureError, IncomingFormatError } from "./errors";
import { MAX_CAPTURE_PAGES, MAX_CAPTURE_PAGE_BYTES, MAX_IMAGE_DIMENSION, MAX_INCOMING_BYTES } from "./limits";
import { receiveIncomingInvoice, type ReceiveResult } from "./receive";

export interface CaptureOptions {
  docType?: DocType;
  actor: string;
  now?: Date;
}

/** Prueft die Seiten und baut das PDF; wirft `CaptureError` bzw. `IncomingFormatError` (TOO_LARGE). */
function buildCapturePdf(pages: Buffer[]): Buffer {
  if (pages.length < 1) throw new CaptureError("NOT_JPEG");
  if (pages.length > MAX_CAPTURE_PAGES) throw new CaptureError("TOO_MANY_PAGES");
  let total = 0;
  for (const page of pages) {
    if (page.length > MAX_CAPTURE_PAGE_BYTES) throw new CaptureError("PAGE_TOO_LARGE");
    total += page.length;
  }
  if (total > MAX_INCOMING_BYTES) throw new IncomingFormatError("Die Datei ist zu gross (maximal 15 MB).", "TOO_LARGE");
  for (const page of pages) {
    const container = detectContainer(page);
    if (container.type !== "IMAGE" || container.mime !== "image/jpeg") throw new CaptureError("NOT_JPEG");
    const info = jpegSanitize(page)?.info;
    if (info === undefined) throw new CaptureError("NOT_JPEG");
    if (info.width < 1 || info.height < 1 || info.width > MAX_IMAGE_DIMENSION || info.height > MAX_IMAGE_DIMENSION) {
      throw new CaptureError("DIMENSION");
    }
  }
  const pdf = jpegsToPdf(pages);
  if (pdf.length > MAX_INCOMING_BYTES) throw new IncomingFormatError("Die Datei ist zu gross (maximal 15 MB).", "TOO_LARGE");
  return pdf;
}

export async function receiveIncomingCapture(orgId: string, pages: Buffer[], opts: CaptureOptions): Promise<ReceiveResult> {
  const now = opts.now ?? new Date();
  const pdf = buildCapturePdf(pages);
  return receiveIncomingInvoice(orgId, pdf, {
    fileName: `foto-${berlinDateKey(now)}.pdf`,
    channel: "UPLOAD",
    actor: opts.actor,
    now,
    docType: opts.docType ?? "INVOICE",
    capture: { pages: pages.length, pageSha256: pages.map((p) => createHash("sha256").update(p).digest("hex")) },
  });
}
