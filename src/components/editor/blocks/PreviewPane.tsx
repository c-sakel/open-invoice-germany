"use client";

/** Live-Vorschau neben dem Formular (ab 1280 px): klebt beim Rollen und rollt bei mehreren Seiten fuer sich. */
import { Button } from "@/components/ui/Button";
import type { LivePreviewState } from "../use-live-preview";
import { OpenPdfLink, PreviewPagesView, previewStatus } from "./PreviewPagesView";

export function PreviewPane({ state, onRetry, onEnlarge }: { state: LivePreviewState; onRetry: () => void; onEnlarge: () => void }) {
  return (
    <aside aria-label="Vorschau" className="hidden min-w-0 xl:sticky xl:top-[4.5rem] xl:block xl:max-h-[calc(100dvh-10rem)] xl:overflow-y-auto xl:pr-1">
      <div className="sticky top-0 z-10 flex min-h-10 items-center gap-2 bg-paper pb-2">
        <h2 className="font-semibold text-ink">Vorschau</h2>
        <span className="min-w-0 flex-1 truncate text-xs text-ink-muted">{previewStatus(state)}</span>
        <OpenPdfLink state={state} />
        <Button variant="quiet" size="sm" onClick={onEnlarge}>
          Vergrößern
        </Button>
      </div>
      <PreviewPagesView state={state} onRetry={onRetry} />
    </aside>
  );
}
