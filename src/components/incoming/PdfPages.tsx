"use client";

import { useEffect, useState } from "react";
import { MAX_PDF_PAGES, renderPdfPages } from "./pdf-pages";
import { ZoomImage } from "./ZoomImage";

export function PdfLoading({ more = false }: { more?: boolean }) {
  return (
    <p role="status" className="p-4 text-center text-sm text-ink-muted">
      {more ? "Weitere Seiten werden geladen …" : "Beleg wird geladen …"}
    </p>
  );
}

/** PDF-Seiten untereinander als Bilder, hoechstens `maxPages`. `onFail`: Datei nicht darstellbar (z. B. mit Kennwort). */
export function PdfPages({ src, fileName, onFail, maxPages = MAX_PDF_PAGES }: { src: string; fileName: string; onFail: () => void; maxPages?: number }) {
  const [pages, setPages] = useState<string[]>([]);
  const [total, setTotal] = useState<number | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    const urls: string[] = [];
    renderPdfPages(src, abort.signal, (image) => {
      urls.push(URL.createObjectURL(image));
      setPages([...urls]);
    }, maxPages)
      .then((n) => {
        if (!abort.signal.aborted) setTotal(n);
      })
      .catch((e: unknown) => {
        if (abort.signal.aborted) return;
        console.warn("PDF-Seiten nicht darstellbar", e);
        onFail();
      });
    return () => {
      abort.abort();
      for (const u of urls) URL.revokeObjectURL(u);
    };
    // onFail setzt nur einen Zustand; ein neuer Verweis darf nicht neu zeichnen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, maxPages]);

  return (
    <div className="space-y-2">
      {pages.map((p, i) => (
        <ZoomImage key={p} src={p} alt={`Beleg ${fileName}, Seite ${i + 1}`} />
      ))}
      {total === null ? (
        <PdfLoading more={pages.length > 0} />
      ) : total > maxPages ? (
        <p className={`text-center text-sm text-ink-soft ${maxPages === 1 ? "p-2" : "p-4"}`}>
          {maxPages === 1 ? `Seite 1 von ${total}` : `Hier stehen die ersten ${maxPages} von ${total} Seiten. Alle Seiten: „In neuem Tab öffnen“.`}
        </p>
      ) : null}
    </div>
  );
}
