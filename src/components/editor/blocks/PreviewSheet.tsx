"use client";

/**
 * Vorschau als Blatt ueber dem Editor: am Handy und auf schmalen Bildschirmen der einzige Ort der Vorschau, daneben zum
 * Vergroessern. Zeigt dieselben Seiten wie `PreviewPane` (`useLivePreview`), laedt also nichts doppelt.
 *
 * Fokus/Tastatur: Beim Oeffnen wandert der Fokus auf "Schließen" und kehrt beim Schliessen zurueck. Ein Listener am
 * Dokument faengt Escape unabhaengig vom Fokus ab und haelt Tab im Blatt.
 */
import { useEffect, useRef, useState } from "react";
import { previewPanelClass, PREVIEW_WIDE_KEY } from "@/lib/editor/constants";
import { getFocusable } from "@/lib/focus";
import { Button } from "@/components/ui/Button";
import type { LivePreviewState } from "../use-live-preview";
import { OpenPdfLink, PreviewPagesView, previewStatus } from "./PreviewPagesView";

export function PreviewSheet({ open, onClose, state, onRetry }: { open: boolean; onClose: () => void; state: LivePreviewState; onRetry: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  // Panelbreite (Phase 12a, Task 2): Default schmal, Praeferenz je Geraet in
  // localStorage — gleiches Muster wie `Sidebar.tsx`/`SidebarGroup.tsx` (`setTimeout(0)`
  // im Lese-Effekt, damit `react-hooks/set-state-in-effect` das `setState` nicht als
  // synchron im Effektkoerper einstuft; try/catch fuer den privaten Modus ohne Storage).
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        setWide(localStorage.getItem(PREVIEW_WIDE_KEY) === "1");
      } catch {
        // kein Storage (privater Modus) — schmal bleiben
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);

  function toggleWide() {
    // Fix-Welle 12a (M5): der localStorage-Zugriff stand bisher im Updater selbst —
    // Updater-Funktionen muessen rein sein (React ruft sie im StrictMode zweimal auf),
    // der Seiteneffekt gehoert daher vor `setWide`.
    const next = !wide;
    try {
      localStorage.setItem(PREVIEW_WIDE_KEY, next ? "1" : "0");
    } catch {
      // ignorieren
    }
    setWide(next);
  }

  // Fokus beim Oeffnen in den Dialog verschieben (Modulkommentar) und beim Schliessen
  // auf das zuvor fokussierte Element zurueckstellen — ein `setTimeout(0)` wie
  // `CommandPalette.tsx` L69-72, damit der Browser das gerade gemountete Panel schon
  // im DOM hat, bevor `focus()` greift.
  useEffect(() => {
    if (!open) return;
    previouslyFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const t = setTimeout(() => closeBtnRef.current?.focus(), 0);
    return () => {
      clearTimeout(t);
      previouslyFocusedRef.current?.focus();
      previouslyFocusedRef.current = null;
    };
  }, [open]);

  // Escape unabhaengig vom aktuellen Fokusziel + einfacher Fokus-Trap (Tab/Shift+Tab
  // zirkuliert innerhalb des Panels) — ueber einen document-Listener statt nur des
  // Overlay-`onKeyDown` (das nur greift, wenn der Fokus bereits innerhalb des Dialogs
  // liegt, siehe Modulkommentar).
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusable = getFocusable(panel);
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    // Escape faengt der document-Listener oben ab (unabhaengig vom Fokusziel).
    <div className="fixed inset-0 z-50 flex justify-end bg-ink/40" role="dialog" aria-modal="true" aria-label="Vorschau">
      <button type="button" aria-label="Schließen" tabIndex={-1} className="absolute inset-0 cursor-default" onClick={onClose} />
      <div ref={panelRef} className={`relative flex h-full flex-col bg-paper shadow-2xl ${previewPanelClass(wide)}`}>
        <div className="flex items-center gap-1 border-b border-rule bg-sheet px-4 py-2 sm:gap-2">
          <h2 className="text-sm font-semibold text-ink">Vorschau</h2>
          <span className="min-w-0 flex-1 truncate text-xs text-ink-muted">{previewStatus(state)}</span>
          <OpenPdfLink state={state} />
          <Button variant="secondary" size="sm" onClick={onRetry} disabled={state.loading} className="max-sm:hidden">
            Neu laden
          </Button>
          <Button variant="secondary" size="sm" onClick={toggleWide} aria-pressed={wide} className="max-xl:hidden">
            {wide ? "Schmal" : "Breit"}
          </Button>
          <Button ref={closeBtnRef} variant="quiet" onClick={onClose} aria-label="Schließen" className="min-w-10 px-0">
            ✕
          </Button>
        </div>
        <div className="flex-1 overflow-auto overscroll-contain p-3 sm:p-6">
          <PreviewPagesView state={state} onRetry={onRetry} />
        </div>
      </div>
    </div>
  );
}
