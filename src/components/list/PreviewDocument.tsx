"use client";

import { useEffect, useState } from "react";
import { PdfLoading, PdfPages } from "@/components/incoming/PdfPages";
import { ZoomImage } from "@/components/incoming/ZoomImage";
import { useSplitList } from "./SplitList";

/** Beim schnellen Durchblaettern mit den Pfeiltasten wird nicht jede Datei geholt. */
const DELAY_MS = 350;

/** Erste Seite des Belegs in der Vorschau: als Bild gezeichnet (kein Rahmen, passt zur CSP), erst nach kurzer Pause geladen. */
export function PreviewDocument({ src, mime = "application/pdf", name }: { src: string; mime?: string; name: string }) {
  const wide = useSplitList()?.wide === true;
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!wide) return;
    const t = setTimeout(() => setReady(true), DELAY_MS);
    return () => clearTimeout(t);
  }, [wide]);

  const pdf = mime === "application/pdf";
  if (!pdf && mime !== "image/png" && mime !== "image/jpeg") {
    return <p className="mt-4 rounded-md bg-well p-4 text-center text-sm text-ink-soft">Diese Datei hat kein Bild. „Öffnen“ zeigt den Inhalt.</p>;
  }
  if (failed) return <p className="mt-4 rounded-md bg-well p-4 text-center text-sm text-ink-soft">Der Beleg lässt sich hier nicht anzeigen.</p>;
  return (
    <div className="mt-4 min-h-64 overflow-hidden rounded-md border border-rule bg-well">
      {!ready ? (
        <PdfLoading />
      ) : pdf ? (
        <PdfPages src={src} fileName={name} maxPages={1} onFail={() => setFailed(true)} />
      ) : (
        <ZoomImage src={src} alt={`Beleg ${name}`} onError={() => setFailed(true)} />
      )}
    </div>
  );
}
