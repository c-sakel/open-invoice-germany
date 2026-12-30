"use client";

import { useState, useSyncExternalStore, type ReactNode } from "react";
import { PdfViewToolbar, previewLinkCls } from "@/components/detail/PdfViewToolbar";
import { sizeLabel } from "./incoming-ui";

interface Props {
  id: string;
  fileName: string;
  mime: string;
  size: number;
  /** Lesefassung einer reinen XML-Rechnung: steht anstelle der Datei. */
  reading?: ReactNode;
}

const noSubscribe = () => () => undefined;

/** Kann der Browser PDFs in der Seite anzeigen? Viele Handys koennen es nicht (`navigator.pdfViewerEnabled`). */
function usePdfViewer(): boolean {
  return useSyncExternalStore(
    noSubscribe,
    () => navigator.pdfViewerEnabled !== false,
    () => true,
  );
}

function Notice({ children, href, download, action }: { children: ReactNode; href: string; download: boolean; action: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-rule-strong bg-sheet p-6 text-center text-sm text-ink-soft">
      <p>{children}</p>
      <a href={href} {...(download ? { download: true } : { target: "_blank", rel: "noreferrer" })} className="rounded-md border border-rule-strong bg-sheet px-4 py-2 font-medium text-ink hover:bg-paper">
        {action}
      </a>
    </div>
  );
}

/**
 * Der Beleg selbst: PDF im Betrachter des Browsers, Foto als Bild, reine XML-Rechnung als Lesefassung. Andere Dateien
 * nennt ein Hinweis mit Download. Auf schmalen Bildschirmen ein- und ausklappbar.
 */
export function IncomingDocument({ id, fileName, mime, size, reading }: Props) {
  const [open, setOpen] = useState(true);
  const [failed, setFailed] = useState(false);
  const pdfViewer = usePdfViewer();
  const base = `/api/incoming-invoices/${encodeURIComponent(id)}`;
  const preview = `${base}/preview`;
  const original = `${base}/file?kind=original`;
  const image = mime === "image/png" || mime === "image/jpeg";

  let body: ReactNode;
  if (reading) {
    body = (
      <div className="h-full overflow-y-auto rounded-lg border border-rule bg-sheet p-4">
        <p className="mb-3 text-xs text-ink-muted">Lesefassung der E-Rechnung. Maßgeblich ist die Originaldatei.</p>
        {reading}
      </div>
    );
  } else if (mime === "application/pdf") {
    body = pdfViewer ? (
      <PdfViewToolbar src={preview} title={`Beleg ${fileName}`} downloadHref={original} fill />
    ) : (
      <Notice href={preview} download={false} action="In neuem Tab öffnen">
        Dieser Browser zeigt PDFs nicht direkt auf der Seite an.
      </Notice>
    );
  } else if (image && !failed) {
    body = (
      <div className="flex h-full min-h-0 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <a href={preview} target="_blank" rel="noreferrer" className={previewLinkCls}>
            In neuem Tab öffnen
          </a>
          <a href={original} download className={previewLinkCls}>
            Herunterladen
          </a>
        </div>
        <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-rule bg-well">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={preview}
            alt={`Foto des Belegs ${fileName}`}
            // Der Fehler kann vor dem Anbinden von onError eintreten: beim Einhaengen nachsehen.
            ref={(el) => {
              if (el?.complete && el.naturalWidth === 0) setFailed(true);
            }}
            onError={() => setFailed(true)}
            className="mx-auto h-auto max-w-full"
          />
        </div>
      </div>
    );
  } else {
    body = (
      <Notice href={original} download action="Original herunterladen">
        {image ? "Das Bild kann nicht angezeigt werden." : "Für diesen Dateityp gibt es keine Vorschau."}
      </Notice>
    );
  }

  return (
    <section aria-label="Beleg" className="space-y-2 lg:flex lg:h-full lg:min-h-0 lg:flex-col">
      <div className="flex items-center justify-between gap-3">
        <h2 className="min-w-0 truncate text-sm font-semibold text-ink" title={fileName}>
          {fileName} <span className="font-normal text-ink-muted">· {sizeLabel(size)}</span>
        </h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="beleg-anzeige"
          onClick={() => setOpen((v) => !v)}
          className="shrink-0 rounded-md border border-rule-strong bg-sheet px-3 py-1.5 text-sm font-medium text-ink-soft hover:bg-paper lg:hidden"
        >
          {open ? "Beleg ausblenden" : "Beleg anzeigen"}
        </button>
      </div>
      <div id="beleg-anzeige" className={`h-[60dvh] lg:block lg:h-auto lg:min-h-0 lg:flex-1 ${open ? "" : "hidden"}`}>
        {body}
      </div>
    </section>
  );
}
