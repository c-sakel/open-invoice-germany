/**
 * Seiten einer PDF als Bilder, im Browser gezeichnet (pdfjs-dist, erst bei Bedarf geladen). Fuer Handys, die PDFs in der Seite
 * nicht oder nur mit der ersten Seite zeigen. Das PDF wird in einem Worker gelesen; Skripte aus der Datei laufen nicht.
 */

/** Weitere Seiten stehen im Original; schuetzt den Speicher am Handy. */
export const MAX_PDF_PAGES = 10;
/** Breite eines Seitenbildes: scharf genug fuer zweifache Vergroesserung. */
const PAGE_WIDTH = 1600;
/** Obergrenze je Seite (Bildpunkte), z. B. fuer sehr lange Kassenbons. */
const MAX_PIXELS = 8_000_000;

/** Massstab fuer eine Seite: Zielbreite, aber hoechstens `MAX_PIXELS`. */
export function pageScale(width: number, height: number): number {
  return Math.min(PAGE_WIDTH / width, Math.sqrt(MAX_PIXELS / (width * height)));
}

/**
 * Zeichnet die Seiten nacheinander und meldet jede als Blob. Liefert die Seitenzahl der Datei; wirft, wenn die Datei nicht
 * lesbar ist. `signal` bricht ab, dann kommt keine Seite mehr.
 */
export async function renderPdfPages(url: string, signal: AbortSignal, onPage: (image: Blob) => void, maxPages: number = MAX_PDF_PAGES): Promise<number> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Beleg nicht geladen (${res.status})`);
  const data = new Uint8Array(await res.arrayBuffer());
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const assets = new URL(`/api/pdf-assets/${pdfjs.version}/`, window.location.origin).href;
  pdfjs.GlobalWorkerOptions.workerSrc = `${assets}pdf.worker.min.mjs`;
  signal.throwIfAborted();
  const task = pdfjs.getDocument({ data, wasmUrl: assets, useWasm: false, verbosity: pdfjs.VerbosityLevel.ERRORS });
  const stop = () => void task.destroy();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const doc = await task.promise;
    for (let n = 1; n <= Math.min(doc.numPages, maxPages); n += 1) {
      const page = await doc.getPage(n);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: pageScale(size.width, size.height) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvas, viewport }).promise;
      const image = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      // Speicher sofort freigeben: Handys begrenzen die Summe aller Zeichenflaechen.
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();
      signal.throwIfAborted();
      if (image === null) throw new Error("Seite nicht gezeichnet");
      onPage(image);
    }
    return doc.numPages;
  } finally {
    signal.removeEventListener("abort", stop);
    await task.destroy();
  }
}
