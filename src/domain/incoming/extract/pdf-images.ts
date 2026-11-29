/**
 * JPEG-Seiten aus einem PDF (gescannte PDFs, Kamera-PDFs) als Eingabe fuer die KI-Auslesung. Der Scanner im
 * isolierten Worker (src/workers/incoming-worker.mjs, Auftrag "pdf-images") liefert rohe JPEG-Bytes ohne
 * Dekodierung; andere Bildfilter werden ignoriert.
 */
import { runIsolated } from "@/lib/worker/isolated";
import { MAX_AI_IMAGE_BYTES, MAX_INCOMING_BYTES, MAX_PDF_CANDIDATES, MAX_PDF_IMAGES, PDF_EXTRACT_TIMEOUT_MS } from "../limits";
import { runQueued } from "./worker-queue";

export type PdfImagesResult =
  | { status: "OK"; images: Uint8Array[] }
  | { status: "UNREADABLE"; reason: "ENCRYPTED" | "BROKEN" | "TIMEOUT" | "OUT_OF_MEMORY" | "BUSY" | "TOO_LARGE" };

const QUEUE_KEY = Symbol.for("oig.pdfImages.state");
const IMAGES_HEAP_MB = 192;

function readImages(v: unknown): Uint8Array[] | null {
  if (typeof v !== "object" || v === null) return null;
  const list = (v as { images?: unknown }).images;
  if (!Array.isArray(list) || list.length > MAX_PDF_IMAGES) return null;
  const out: Uint8Array[] = [];
  for (const b of list) {
    if (!(b instanceof Uint8Array) || b.byteLength > MAX_AI_IMAGE_BYTES || b.byteLength < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
    out.push(b);
  }
  return out;
}

export async function extractPdfJpegs(bytes: Uint8Array): Promise<PdfImagesResult> {
  if (bytes.byteLength > MAX_INCOMING_BYTES) return { status: "UNREADABLE", reason: "TOO_LARGE" };
  const own = Uint8Array.from(bytes);
  const result = await runQueued(QUEUE_KEY, async (): Promise<PdfImagesResult> => {
    const res = await runIsolated<Uint8Array, unknown>({
      job: "pdf-images",
      input: own,
      params: { maxImages: MAX_PDF_IMAGES, maxImageBytes: MAX_AI_IMAGE_BYTES, maxCandidates: MAX_PDF_CANDIDATES },
      timeoutMs: PDF_EXTRACT_TIMEOUT_MS,
      maxHeapMb: IMAGES_HEAP_MB,
    });
    if (!res.ok) {
      if (res.reason === "TIMEOUT") return { status: "UNREADABLE", reason: "TIMEOUT" };
      if (res.reason === "OUT_OF_MEMORY") return { status: "UNREADABLE", reason: "OUT_OF_MEMORY" };
      return { status: "UNREADABLE", reason: res.code === "ENCRYPTED" ? "ENCRYPTED" : "BROKEN" };
    }
    const images = readImages(res.value);
    return images === null ? { status: "UNREADABLE", reason: "BROKEN" } : { status: "OK", images };
  });
  return result ?? { status: "UNREADABLE", reason: "BUSY" };
}
