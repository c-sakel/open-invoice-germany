// src/components/shell/SearchTrigger.tsx
"use client";

import { useEffect, useState } from "react";
import { NavIcon } from "./NavIcons";
import { useShell } from "./ShellProvider";

/**
 * Trigger-Button fuer die Befehlspalette (Phase 11a, Task 5 Fix 1). Rendert nur den Button —
 * das Overlay lebt als Singleton in `CommandPalette` (einmal in `AppShell` gemountet). Kann
 * gleichzeitig an mehreren Stellen (Sidebar, Topbar, Drawer-Sidebar) gemountet sein: alle
 * Instanzen teilen sich denselben `ShellProvider`-Zustand, es entsteht kein zweites Overlay.
 *
 * `compact`: Icon-only-Variante fuer die schmale Topbar (mobil); die Sidebar nutzt die volle
 * Breite mit Label und Tastenkuerzel-Hinweis.
 */
/** `navigator.userAgentData` (User-Agent Client Hints) ist nicht in allen Browsern
 *  vorhanden — lokal getypt statt `any`, `navigator.platform` bleibt der Fallback
 *  (Abschluss-Review M15: `navigator.platform` ist deprecated). */
interface NavigatorWithUserAgentData extends Navigator {
  userAgentData?: { platform?: string };
}

export function SearchTrigger({ compact = false }: { compact?: boolean }) {
  const { openSearch } = useShell();
  // `navigator.*` ist am Server nicht verfuegbar und wuerde beim ersten Client-Render vor
  // der Hydration ohnehin nicht zum SSR-Markup passen (Hydration-Mismatch) — deshalb erst
  // nach dem Mount lesen; setState per `setTimeout(0)` wie in `Sidebar` (react-hooks/set-
  // state-in-effect vermeiden).
  const [isMac, setIsMac] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      const nav = navigator as NavigatorWithUserAgentData;
      const platform = nav.userAgentData?.platform ?? nav.platform;
      setIsMac(/Mac/.test(platform));
    }, 0);
    return () => clearTimeout(t);
  }, []);

  if (compact) {
    return (
      <button type="button" onClick={openSearch} aria-label="Suchen" title="Suchen" className="rounded-md p-1.5 text-ink-soft hover:bg-well">
        <NavIcon name="search" className="h-5 w-5" />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={openSearch}
      className="flex h-10 w-full items-center gap-2 rounded-md bg-sheet px-3 text-left text-sm text-ink-muted shadow-card transition-colors hover:text-ink"
      aria-label="Suchen"
    >
      <NavIcon name="search" className="h-4 w-4" />
      <span className="flex-1">Suchen</span>
      <kbd className="rounded bg-well px-1.5 py-0.5 text-[0.6875rem] text-ink-muted">{isMac ? "⌘K" : "Strg K"}</kbd>
    </button>
  );
}
