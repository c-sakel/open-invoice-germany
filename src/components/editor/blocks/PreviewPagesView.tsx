"use client";

/**
 * Seiten der Live-Vorschau als Papier. Waehrend neu gezeichnet wird, bleibt die letzte Fassung stehen; ein Fehler steht
 * darueber und nimmt sie nicht weg. `tabular` am Rahmen: "Beträge verbergen" macht auch die Vorschau unleserlich.
 */
import { Button } from "@/components/ui/Button";
import type { LivePreviewState } from "../use-live-preview";

export function PreviewPagesView({ state, onRetry }: { state: LivePreviewState; onRetry: () => void }) {
  const { value, loading, error } = state;
  return (
    <div className="space-y-3">
      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 whitespace-pre-line rounded-[var(--radius-control)] border border-stamp/30 bg-stamp/10 p-3 text-sm text-stamp">
          <span className="min-w-0">{error}</span>
          <Button variant="secondary" size="sm" onClick={onRetry} disabled={loading}>
            Neu laden
          </Button>
        </div>
      )}
      {value ? (
        <div className="tabular space-y-3">
          {value.images.map((src, i) => (
            // eslint-disable-next-line @next/next/no-img-element -- lokale Blob-Vorschau
            <img key={i} src={src} alt={`Vorschau, Seite ${i + 1} von ${value.pageCount}`} className="block w-full rounded-[2px] border border-rule bg-white shadow-sm" />
          ))}
          {value.pageCount > value.images.length && <p className="text-sm text-ink-muted">Alle {value.pageCount} Seiten siehst du mit „PDF öffnen“.</p>}
        </div>
      ) : (
        !error && (
          <div role="status" className="flex aspect-[210/297] w-full items-center justify-center rounded-[2px] border border-rule bg-white text-sm shadow-sm">
            <span className="rounded bg-well px-2 py-1 text-ink-muted">Vorschau wird geladen …</span>
          </div>
        )
      )}
    </div>
  );
}

/** Stand der Vorschau als kurzer Text neben der Ueberschrift. */
export function previewStatus(state: LivePreviewState): string {
  if (state.loading) return state.value ? "wird aktualisiert …" : "";
  return state.error ? "nicht aktuell" : "";
}

export function OpenPdfLink({ state }: { state: LivePreviewState }) {
  if (!state.value) return null;
  return (
    <a href={state.value.pdf} target="_blank" rel="noopener" className="inline-flex min-h-8 items-center rounded-[var(--radius-control)] px-2 text-[13px] font-medium text-pen hover:bg-well">
      PDF öffnen
    </a>
  );
}
