/**
 * Vorschau eines Entwurfs als Seitenbilder: PDF von `POST /api/pdf/preview` holen und im Browser zeichnen (pdfjs-dist, erst
 * bei Bedarf geladen). Bilder statt der PDF-Anzeige des Browsers, damit die letzte Fassung stehen bleibt, waehrend die
 * naechste entsteht, und das Handy alle Seiten zeigt.
 */
import { MAX_PDF_PAGES, pageScale } from "@/components/incoming/pdf-pages";
import { responseErrorText, type IssueLike } from "@/lib/forms/issue-text";
import { PREVIEW_URL, PreviewError } from "@/lib/editor/preview";

export interface PreviewPages {
  /** Blob-Adressen der gezeichneten Seiten, hoechstens `MAX_PDF_PAGES`. */
  images: string[];
  pageCount: number;
  /** Blob-Adresse der PDF-Datei. */
  pdf: string;
}

export function releasePreviewPages(p: PreviewPages): void {
  for (const url of [...p.images, p.pdf]) URL.revokeObjectURL(url);
}

async function drawPages(data: Uint8Array, signal: AbortSignal): Promise<{ images: Blob[]; pageCount: number }> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const assets = new URL(`/api/pdf-assets/${pdfjs.version}/`, window.location.origin).href;
  pdfjs.GlobalWorkerOptions.workerSrc = `${assets}pdf.worker.min.mjs`;
  signal.throwIfAborted();
  const task = pdfjs.getDocument({ data, wasmUrl: assets, useWasm: false, verbosity: pdfjs.VerbosityLevel.ERRORS });
  const stop = () => void task.destroy();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const doc = await task.promise;
    const images: Blob[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PDF_PAGES); n += 1) {
      const page = await doc.getPage(n);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: pageScale(size.width, size.height) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvas, viewport }).promise;
      const image = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();
      signal.throwIfAborted();
      if (image === null) throw new Error("Seite nicht gezeichnet");
      images.push(image);
    }
    return { images, pageCount: doc.numPages };
  } finally {
    signal.removeEventListener("abort", stop);
    await task.destroy();
  }
}

export async function loadPreviewPages(body: string, signal: AbortSignal): Promise<PreviewPages> {
  const res = await fetch(PREVIEW_URL, { method: "POST", headers: { "content-type": "application/json" }, body, signal });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string; issues?: IssueLike[] };
    throw new PreviewError(responseErrorText(j, "Die Vorschau konnte nicht geladen werden."));
  }
  const bytes = await res.arrayBuffer();
  // Erst kopieren: pdf.js uebernimmt den Speicher der Datei.
  const file = new Blob([bytes], { type: "application/pdf" });
  const { images, pageCount } = await drawPages(new Uint8Array(bytes), signal);
  return { images: images.map((b) => URL.createObjectURL(b)), pageCount, pdf: URL.createObjectURL(file) };
}
