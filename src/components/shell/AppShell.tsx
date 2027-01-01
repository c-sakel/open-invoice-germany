// src/components/shell/AppShell.tsx
import { Suspense, type ReactNode } from "react";
import type { Brand } from "@/domain/settings/brand";
import { SOURCE_URL } from "@/domain/settings/brand";
import type { UpdateNotice } from "@/domain/system/update-check";
import { DEFAULT_APP_NAME } from "@/lib/brand-defaults";
import type { ShellTimer } from "@/components/time/RunningTimer";
import { BottomNav } from "./BottomNav";
import { CommandPalette } from "./CommandPalette";
import { PageTransition } from "./PageTransition";
import { ShellProvider } from "./ShellProvider";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";

interface Props {
  orgName: string;
  unreadCount: number;
  appVersion: string;
  update: UpdateNotice | null;
  brand: Brand;
  /** Menuepunkt "Lager" zeigen (Bestand oder Lagerorte vorhanden). */
  showStock?: boolean;
  /** Laufende Uhr der angemeldeten Person. */
  timer?: ShellTimer | null;
  children: ReactNode;
}

/**
 * App-Shell (Phase 11a): Sidebar links ab `lg`, darunter Topbar, untere Leiste (`BottomNav`) und Menue als Drawer. `Sidebar` nutzt
 * `useSearchParams` und braucht deshalb eine Suspense-Grenze (Next App Router). Die
 * Befehlspalette (Task 5 Fix 1) haengt am `ShellProvider`-Kontext: genau EINE
 * `CommandPalette`-Instanz hier, ausserhalb von Sidebar/Topbar; deren `SearchTrigger`-Buttons
 * (Sidebar, Topbar, Drawer-Sidebar) oeffnen sie ueber den geteilten Kontext, statt jeweils
 * eine eigene Instanz mit eigenem Zustand mitzubringen.
 */
export function AppShell({ orgName, unreadCount, appVersion, update, brand, showStock, timer = null, children }: Props) {
  return (
    <ShellProvider>
      <a
        href="#hauptinhalt"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-sheet focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-pen focus:shadow-lg focus:outline focus:outline-2 focus:outline-pen"
      >
        Zum Hauptinhalt springen
      </a>
      <div className="flex min-h-screen">
        <div className="sticky top-0 hidden h-screen lg:block">
          <Suspense fallback={<div className="h-full w-[15.5rem] bg-paper" />}>
            <Sidebar orgName={orgName} unreadCount={unreadCount} appVersion={appVersion} update={update} brand={brand} showStock={showStock} timer={timer} />
          </Suspense>
        </div>
        {/* Unterhalb `lg` Platz fuer die untere Leiste, damit sie nie Inhalt verdeckt. */}
        <div className="flex min-w-0 flex-1 flex-col pb-[var(--bottom-nav)]">
          <Suspense fallback={null}>
            <Topbar orgName={orgName} unreadCount={unreadCount} appVersion={appVersion} update={update} brand={brand} showStock={showStock} timer={timer} />
          </Suspense>
          <main id="hauptinhalt" tabIndex={-1} className="mx-auto w-full max-w-[86rem] flex-1 px-4 py-5 has-[[data-wide]]:max-w-[104rem] sm:px-7 sm:py-7 2xl:px-10">
            <PageTransition>{children}</PageTransition>
          </main>
          <footer className="mx-auto w-full px-4 py-6 text-xs sm:px-6 2xl:px-9 text-ink-muted">
            {/* M1 (Fix-Welle 12c): ohne eigenen Instanznamen zeigte die Fusszeile den
                Produktnamen doppelt ("OpenInvoice Germany · powered by OpenInvoice
                Germany · AGPL-3.0") — der fuehrende Teil erscheint nur bei einer
                tatsaechlich abweichenden Marke. Betreiber-Ruling (2026-09-09):
                Beratungs-Hinweis aus der Fusszeile entfernt (steht bereits in
                COMPLIANCE.md) — die AGPL-Zeile bleibt als Lizenzbedingung unveraendert. */}
            {brand.appName !== DEFAULT_APP_NAME && `${brand.appName} · `}powered by OpenInvoice Germany · AGPL-3.0 ·{" "}
            <a href={SOURCE_URL} className="underline hover:text-ink-soft">Quellcode</a>
          </footer>
        </div>
      </div>
      <Suspense fallback={null}>
        <BottomNav />
      </Suspense>
      <CommandPalette />
    </ShellProvider>
  );
}
