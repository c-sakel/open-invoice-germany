// src/components/shell/CommandPalette.tsx
"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getFocusable } from "@/lib/focus";
import { findFeatures, findNotIncluded } from "@/lib/features";
import { findPages } from "@/lib/nav";
import { useGrant } from "@/components/auth/RoleProvider";
import { canAccess } from "@/lib/auth/access-routes";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { NavIcon } from "./NavIcons";
import { useShell } from "./ShellProvider";

interface Hit {
  id: string;
  title: string;
  subtitle: string | null;
  href: string;
}
interface Group {
  key: string;
  label: string;
  hits: Hit[];
}

const QUICK_ACTIONS: Hit[] = [
  { id: "new-invoice", title: "Neue Rechnung", subtitle: "Schnellaktion", href: "/rechnungen/neu" },
  { id: "new-quote", title: "Neues Angebot", subtitle: "Schnellaktion", href: "/dokumente/neu" },
  { id: "scan", title: "Beleg scannen", subtitle: "Schnellaktion", href: "/eingang?scan=1" },
  { id: "new-customer", title: "Neuer Kunde", subtitle: "Schnellaktion", href: "/kunden/neu" },
  { id: "new-project", title: "Neues Projekt", subtitle: "Schnellaktion", href: "/projekte/neu" },
  { id: "new-time", title: "Zeit eintragen oder Uhr starten", subtitle: "Schnellaktion", href: "/zeiten?neu=1" },
];

/**
 * Befehlspalette (Phase 11a, Task 5 Fix 1): Singleton in `AppShell` (Oeffnen/Schliessen ueber
 * `ShellProvider`, Trigger `SearchTrigger`). Eingabe geht mit 200 ms Verzoegerung an `GET
 * /api/search`; Pfeiltasten/Enter navigieren, Escape schliesst, ohne Eingabe Schnellaktionen.
 */
export function CommandPalette() {
  const router = useRouter();
  const grant = useGrant();
  // Der Prüfzugang sucht in den Listen seines Zeitraums, hier findet er nur die Seiten.
  const searchesData = grant.role !== "PRUEFUNG";
  const { searchOpen, openSearch, closeSearch, unsavedRef } = useShell();
  const [q, setQ] = useState("");
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(false);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Unsaved-Guard (S3, Fix-Welle 1): eigener ConfirmDialog statt `window.confirm` —
  // EditorHeader.tsx haelt ausdruecklich fest, dass der Zurueck-Link-Guard bewusst KEIN
  // `window.confirm` nutzt (nur `beforeunload` greift auf den Browserdialog zurueck), die
  // Palette bricht bisher mit dieser Entscheidung. `pendingHit` haelt das Navigationsziel,
  // bis der Nutzer im Dialog bestaetigt (oder abbricht).
  const confirmDialogRef = useRef<ConfirmDialogHandle>(null);
  const [pendingHit, setPendingHit] = useState<Hit | null>(null);

  // Seiten der App (auch unter frueheren Namen) stehen ohne Serveranfrage ueber den Treffern aus der Datenbank.
  const sections = useMemo<Group[]>(() => {
    if (q.trim().length < 2) return [{ key: "quick", label: "Schnellaktionen", hits: QUICK_ACTIONS.filter((a) => canAccess(grant, a.href)) }];
    const pages = findPages(q, 20).filter((p) => canAccess(grant, p.href)).slice(0, 6).map((p) => ({ id: `page:${p.href}`, title: p.label, subtitle: p.group, href: p.href }));
    // Funktionen, die in einer Seite stecken; steht die Seite selbst schon oben, reicht sie.
    const shown = new Set(pages.map((p) => p.href));
    const features = findFeatures(q).filter((f) => !shown.has(f.href) && canAccess(grant, f.href)).slice(0, 4).map((f) => ({ id: `feature:${f.label}`, title: f.label, subtitle: f.text, href: f.href }));
    const missing = (canAccess(grant, "/funktionen") ? findNotIncluded(q) : []).map((n) => ({ id: `missing:${n.label}`, title: n.label, subtitle: n.text, href: "/funktionen" }));
    return [
      ...(pages.length > 0 ? [{ key: "pages", label: "Seiten", hits: pages }] : []),
      ...(features.length > 0 ? [{ key: "features", label: "Funktionen", hits: features }] : []),
      ...groups,
      ...(missing.length > 0 ? [{ key: "missing", label: "Nicht enthalten", hits: missing }] : []),
    ];
  }, [q, groups, grant]);
  const flat = useMemo<Hit[]>(() => sections.flatMap((g) => g.hits), [sections]);

  const close = useCallback(() => {
    closeSearch();
    setQ("");
    setGroups([]);
    setCursor(0);
  }, [closeSearch]);

  // Genau eine Instanz (siehe AppShell) — kein Sichtbarkeits-Guard mehr noetig.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (searchOpen) close();
        else openSearch();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [searchOpen, close, openSearch]);

  // M10: Fokus beim Oeffnen auf die Eingabe, beim Schliessen zurueck aufs vorher fokussierte Element (Muster `PreviewSheet.tsx`).
  useEffect(() => {
    if (!searchOpen) return;
    previouslyFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      clearTimeout(t);
      previouslyFocusedRef.current?.focus();
      previouslyFocusedRef.current = null;
    };
  }, [searchOpen]);

  // Scroll-Sperre waehrend die Palette offen ist; vorherigen Wert im Cleanup wiederherstellen.
  useEffect(() => {
    if (!searchOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [searchOpen]);

  // Fokusfalle: Tab/Shift+Tab zirkuliert innerhalb der Palette (Muster `PreviewSheet.tsx`).
  useEffect(() => {
    if (!searchOpen) return;
    function onKeyDown(e: KeyboardEvent) {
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
  }, [searchOpen]);

  useEffect(() => {
    if (!searchOpen || !searchesData || q.trim().length < 2) return;
    const t = setTimeout(async () => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setLoading(true);
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q.trim())}`, { signal: ctrl.signal });
        if (res.ok) {
          const json = (await res.json()) as { groups: Group[] };
          setGroups(json.groups.filter((g) => g.hits.length > 0));
          setCursor(0);
        }
      } catch {
        // abgebrochen oder Netzfehler — Liste bleibt
      } finally {
        // M11 (Abschluss-Review): nur den Ladeindikator der eigenen Anfrage loeschen — ein
        // abgebrochener aelterer Request darf `loading` nicht faelschlich zuruecksetzen, waehrend eine neuere Anfrage laeuft.
        if (abortRef.current === ctrl) setLoading(false);
      }
    }, 200);
    return () => clearTimeout(t);
  }, [q, searchOpen, searchesData]);

  // Minor (Fix 1): ein noch laufender Request wird auch beim Unmount abgebrochen (z.B. Navigation weg von der Shell) — sonst haengt ein wirkungsloser Fetch nach.
  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  // `cursor` kann veralten, wenn sich `flat` aendert, ohne dass eine Pfeiltaste gedrueckt wurde —
  // die gueltige Position wird deshalb bei jedem Render abgeleitet, nicht per Effekt nachgezogen.
  const safeCursor = flat.length === 0 ? 0 : Math.min(cursor, flat.length - 1);

  function go(hit: Hit) {
    // Unsaved-Guard (Backlog 12e; S3 Fix-Welle 1): die Befehlspalette navigiert per
    // `router.push` und wird deshalb NICHT vom Klick-Abfangjaeger in EditorHeader
    // (a[href]-Capture) erfasst — ohne diese Abfrage verliert ein Sprung aus der Palette
    // den ungespeicherten Entwurf kommentarlos. Bestaetigung ueber den bestehenden
    // `ConfirmDialog` (wie EditorHeader) statt `window.confirm` — die Navigation selbst
    // passiert erst in `confirmPendingNavigation`, nach der Bestaetigung.
    if (unsavedRef.current) {
      setPendingHit(hit);
      confirmDialogRef.current?.open();
      return;
    }
    close();
    router.push(hit.href);
  }

  function confirmPendingNavigation() {
    const hit = pendingHit;
    setPendingHit(null);
    close();
    if (hit) router.push(hit.href);
  }

  function onInputKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor(Math.min(safeCursor + 1, flat.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor(Math.max(safeCursor - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = flat[safeCursor];
      if (hit) go(hit);
    }
    // Escape: siehe onKeyDown am Overlay-Wrapper (schliesst auch bei Fokus ausserhalb des Eingabefelds, z.B. nach Tab auf einen Treffer-Button).
  }

  if (!searchOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-ink/40 p-4 pt-[12vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Suche"
      onKeyDown={(e) => {
        // Fix 1: `stopPropagation` verhindert, dass Escape zusaetzlich den document-Level-Handler des mobilen Drawers erreicht (zweite Verteidigungslinie, siehe Topbar.tsx).
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <button type="button" aria-label="Schließen" onClick={close} className="absolute inset-0 cursor-default" />
      <div ref={panelRef} className="relative w-full max-w-xl overflow-hidden rounded-[var(--radius-card)] bg-sheet shadow-float">
        <div className="flex items-center gap-2 border-b border-rule px-3">
          <NavIcon name="search" className="h-4 w-4 text-ink-muted" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onInputKey}
            placeholder="Belegnummer, Kunde, Produkt oder Seite …"
            className="w-full py-3 text-sm outline-none"
            aria-label="Suchbegriff"
          />
          {loading && <span className="text-xs text-ink-muted">…</span>}
        </div>
        <div className="max-h-[60vh] overflow-y-auto py-2">
          {flat.length === 0 && loading ? (
            <div className="px-4 py-6 text-center text-sm text-ink-muted">Suche läuft …</div>
          ) : flat.length === 0 ? (
            <div className="px-4 py-6 text-center text-sm text-ink-muted">Keine Treffer für „{q}“</div>
          ) : (
            sections.reduce<{ nodes: React.ReactNode[]; offset: number }>(
              (acc, g) => {
                acc.nodes.push(<Section key={g.key} label={g.label} hits={g.hits} offset={acc.offset} cursor={safeCursor} onPick={go} />);
                acc.offset += g.hits.length;
                return acc;
              },
              { nodes: [], offset: 0 },
            ).nodes
          )}
        </div>
      </div>

      <ConfirmDialog
        ref={confirmDialogRef}
        message="Der Beleg hat ungespeicherte Änderungen. Trotzdem wechseln?"
        confirmLabel="Wechseln"
        tone="danger"
        onConfirm={confirmPendingNavigation}
      />
    </div>
  );
}

function Section({ label, hits, offset, cursor, onPick }: { label: string; hits: Hit[]; offset: number; cursor: number; onPick: (h: Hit) => void }) {
  return (
    <div>
      <div className="px-4 pb-1 pt-2 text-[0.6875rem] font-semibold uppercase tracking-wide text-ink-muted">{label}</div>
      {hits.map((h, i) => {
        const idx = offset + i;
        return (
          <button
            key={h.id}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(h)}
            className={`flex w-full items-baseline gap-3 px-4 py-2 text-left text-sm ${idx === cursor ? "bg-pen-wash text-pen" : "text-ink-soft hover:bg-paper"}`}
          >
            <span className="font-medium">{h.title}</span>
            {h.subtitle && <span className="truncate text-xs text-ink-muted">{h.subtitle}</span>}
          </button>
        );
      })}
    </div>
  );
}
