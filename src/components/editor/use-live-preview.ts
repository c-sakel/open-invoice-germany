"use client";

/** Live-Vorschau im Editor: zeichnet den Entwurf nach jeder Eingabepause neu, solange die Vorschau sichtbar ist. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { DraftState } from "@/lib/editor/draft";
import { buildPreviewRequest, createPreviewLoader, type PreviewLoader, type PreviewState } from "@/lib/editor/preview";
import type { LayoutId } from "@/lib/pdf/layouts/ids";
import { loadPreviewPages, releasePreviewPages, type PreviewPages } from "./preview-pages";

/** Ab dieser Breite (Tailwind `xl`) steht die Vorschau neben dem Formular. */
const WIDE_QUERY = "(min-width: 80rem)";

function subscribeWide(onChange: () => void): () => void {
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

export function usePreviewBeside(): boolean {
  return useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE_QUERY).matches,
    () => false,
  );
}

export type LivePreviewState = PreviewState<PreviewPages>;

export function useLivePreview(draft: DraftState, layoutId: LayoutId | undefined, active: boolean): { state: LivePreviewState; retry: () => void } {
  const [state, setState] = useState<LivePreviewState>({ value: null, loading: false, error: null });
  const loaderRef = useRef<PreviewLoader | null>(null);
  useEffect(() => {
    const loader = createPreviewLoader<PreviewPages>({ load: loadPreviewPages, onState: setState, release: releasePreviewPages });
    loaderRef.current = loader;
    return () => {
      loaderRef.current = null;
      loader.dispose();
    };
  }, []);

  const body = useMemo(() => (active ? JSON.stringify(buildPreviewRequest(draft, layoutId)) : null), [active, draft, layoutId]);
  useEffect(() => {
    if (body === null) loaderRef.current?.pause();
    else loaderRef.current?.request(body);
  }, [body]);

  const retry = useCallback(() => loaderRef.current?.retry(), []);
  return { state, retry };
}
