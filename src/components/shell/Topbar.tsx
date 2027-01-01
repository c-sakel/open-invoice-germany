// src/components/shell/Topbar.tsx
"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef } from "react";
import { getFocusable } from "@/lib/focus";
import type { Brand } from "@/domain/settings/brand";
import type { UpdateNotice } from "@/domain/system/update-check";
import { RunningTimer, type ShellTimer } from "@/components/time/RunningTimer";
import { SearchTrigger } from "./SearchTrigger";
import { Sidebar } from "./Sidebar";
import { useShell } from "./ShellProvider";

interface Props {
  orgName: string;
  unreadCount: number;
  appVersion: string;
  update: UpdateNotice | null;
  brand: Brand;
  showStock?: boolean;
  timer?: ShellTimer | null;
}

/** Schmale Kopfleiste unterhalb `lg` und das Menue als Drawer; geoeffnet wird es in der unteren Leiste (`BottomNav`). */
export function Topbar({ orgName, unreadCount, appVersion, update, brand, showStock, timer = null }: Props) {
  const { searchOpen, menuOpen: open, setMenuOpen } = useShell();
  const panelRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  const close = useCallback(() => setMenuOpen(false), [setMenuOpen]);

  // M10 (Phase-11a-Nachtrag, Task 5): Fokus beim Oeffnen in den Drawer verschieben, beim
  // Schliessen zurueck auf das zuvor fokussierte Element (Muster `PreviewSheet.tsx`,
  // `CommandPalette.tsx`).
  useEffect(() => {
    if (!open) return;
    previouslyFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const t = setTimeout(() => {
      const first = panelRef.current ? getFocusable(panelRef.current)[0] : undefined;
      first?.focus();
    }, 0);
    return () => {
      clearTimeout(t);
      previouslyFocusedRef.current?.focus();
      previouslyFocusedRef.current = null;
    };
  }, [open]);

  // Scroll-Sperre waehrend der Drawer offen ist; vorherigen Wert im Cleanup wiederherstellen.
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  // Escape schliesst den Drawer, Tab/Shift+Tab bleibt innerhalb des Panels (Fokusfalle,
  // Muster `PreviewSheet.tsx`) — ein document-Listener, unabhaengig vom aktuellen Fokusziel.
  // Fix 1 (Task 5, wichtig): die Palette kann ueber dem offenen Drawer geoeffnet werden
  // (eigener document-Escape-Handler dort, siehe `CommandPalette.tsx`); ohne Guard wuerde
  // ein Escape dort BEIDE Overlays schliessen. Der Drawer reagiert deshalb nur, wenn entweder
  // die Palette gerade NICHT offen ist, oder der Fokus (trotzdem) im Drawer-Panel liegt —
  // `CommandPalette.tsx` ruft zusaetzlich `stopPropagation()` auf (zweite Verteidigungslinie).
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        const focusInPanel = panelRef.current?.contains(document.activeElement) ?? false;
        if (searchOpen && !focusInPanel) return;
        e.preventDefault();
        close();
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
  }, [open, searchOpen, close]);

  return (
    <>
      <header className="sticky top-0 z-30 flex items-center gap-3 bg-paper/85 backdrop-blur-xl px-4 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] print:hidden lg:hidden">
        <Link href="/" className="flex min-w-0 items-center font-semibold tracking-tight">
          {/* Betreiber-Ruling (2026-09-09): mit hinterlegtem Logo NUR das Bild, kein
              zusaetzlicher Name daneben — der Name bleibt fuer Screenreader am `alt`
              des Bilds (analog Sidebar.tsx). */}
          {brand.hasAppLogo ? (
            // eslint-disable-next-line @next/next/no-img-element -- kein optimierbares statisches Asset (Route liefert dynamisch aus der DB)
            <img src="/api/branding/appLogo" alt={brand.appName} className="h-6 w-auto max-w-full object-contain" />
          ) : (
            <span className="truncate">{brand.appName}</span>
          )}
        </Link>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <RunningTimer timer={timer} variant="bar" />
          <SearchTrigger compact />
        </div>
      </header>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <button type="button" aria-label="Menü schließen" onClick={close} className="absolute inset-0 animate-[fade-in_0.2s_ease-out] bg-[rgb(13_18_33/0.4)]" />
          <div ref={panelRef} className="absolute inset-y-0 left-0 animate-[slide-in-left_0.28s_var(--ease-smooth)] overflow-hidden rounded-r-[var(--radius-card)] shadow-float">
            <Sidebar orgName={orgName} unreadCount={unreadCount} appVersion={appVersion} update={update} brand={brand} showStock={showStock} drawer onClose={close} />
          </div>
        </div>
      )}
    </>
  );
}
