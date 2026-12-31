// src/components/shell/SidebarGroup.tsx
"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { NavGroup, NavItem } from "@/lib/nav";
import { activeGroupKey, itemMatches, SETTINGS_GROUPS, SETTINGS_ITEMS } from "@/lib/nav";
import { NavIcon } from "./NavIcons";
import { UnreadBadge } from "./UnreadBadge";
import { ClarifyBadge } from "./ClarifyBadge";

export const NAV_TOGGLE_EVENT = "oig:nav-toggle";

interface Props {
  group: NavGroup;
  pathname: string;
  search: string;
  collapsed: boolean;
  unreadCount: number;
  onNavigate?: () => void;
}

function ItemLink({ item, active, collapsed, badge, onNavigate, indent }: { item: NavItem; active: boolean; collapsed: boolean; badge: number; onNavigate?: () => void; indent?: boolean }) {
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      title={collapsed ? item.label : undefined}
      aria-current={active ? "page" : undefined}
      className={`relative flex min-h-9 items-center gap-2.5 rounded-md py-1.5 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-pen ${indent ? "pl-9 pr-2" : "px-2"} ${
        active
          ? "bg-pen-wash font-medium text-pen before:absolute before:inset-y-1 before:left-0 before:w-0.5 before:rounded-full before:bg-pen"
          : "text-ink-soft hover:bg-well hover:text-ink"
      }`}
    >
      {item.icon && <NavIcon name={item.icon} className="h-4 w-4 shrink-0" />}
      {!collapsed && <span className="truncate">{item.label}</span>}
      {item.badge === "notifications" && <UnreadBadge collapsed={collapsed} initialCount={badge} />}
      {item.badge === "clarify" && <ClarifyBadge collapsed={collapsed} />}
      {item.badge === "receipts" && <ClarifyBadge collapsed={collapsed} kind="receipts" />}
    </Link>
  );
}

export function SidebarGroup({ group, pathname, search, collapsed, unreadCount, onNavigate }: Props) {
  const storageKey = `oig.nav.open.${group.key}`;
  const activeKey = activeGroupKey(pathname, search);
  const isActiveGroup = activeKey === group.key;
  const defaultCollapsed = group.defaultCollapsed === true;
  const [open, setOpen] = useState(!defaultCollapsed || isActiveGroup);
  const startsActiveRef = useRef(isActiveGroup);

  useEffect(() => {
    // localStorage nur im Effekt (SSR-sicher); setState per setTimeout(0) wie Sidebar.tsx
    // (COLLAPSED_KEY) — Default offen, wenn nichts (oder ein privater Modus ohne Storage)
    // gespeichert ist. Anfangs eingeklappte Gruppen (`defaultCollapsed`) sind nur offen, wenn das
    // gespeichert ist oder die aufgerufene Seite darin steht (sonst faende man sie im Menue nicht).
    const t = setTimeout(() => {
      try {
        const stored = localStorage.getItem(storageKey);
        setOpen(defaultCollapsed ? stored === "1" || startsActiveRef.current : stored !== "0");
      } catch {
        // kein Storage (privater Modus) — Vorgabe behalten
      }
    }, 0);
    return () => clearTimeout(t);
  }, [storageKey, defaultCollapsed]);

  // Abgleich mehrerer Instanzen derselben Gruppe (Desktop-Sidebar und Drawer) sowie anderer
  // Tabs: Event im selben Dokument, `storage` aus anderen Tabs.
  useEffect(() => {
    const onToggleEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ key: string; open: boolean }>).detail;
      if (detail?.key === group.key) setOpen(detail.open);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey) setOpen(event.newValue === null ? !defaultCollapsed : event.newValue !== "0");
    };
    window.addEventListener(NAV_TOGGLE_EVENT, onToggleEvent);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(NAV_TOGGLE_EVENT, onToggleEvent);
      window.removeEventListener("storage", onStorage);
    };
  }, [group.key, storageKey, defaultCollapsed]);

  function toggleOpen() {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(storageKey, next ? "1" : "0");
    } catch {
      // ignorieren
    }
    window.dispatchEvent(new CustomEvent(NAV_TOGGLE_EVENT, { detail: { key: group.key, open: next } }));
  }

  // Fix 1 (Task 5, kritisch): die aktive Gruppe oeffnet sich nur EINMALIG beim UEBERGANG in
  // den aktiven Zustand (z.B. Navigieren hinein) — nicht dauerhaft gepinnt, sonst waere das
  // Chevron auf der eigenen aktiven Gruppe wirkungslos. `prevActiveKeyRef` startet mit dem
  // beim ersten Rendern bereits aktiven Schluessel, damit ein einfaches Neuladen der Seite
  // (Gruppe war schon vorher aktiv) NICHT als Uebergang zaehlt und die gespeicherte
  // Zuklapp-Praeferenz respektiert; nur ein tatsaechlicher Wechsel (andere Gruppe -> diese)
  // loest das einmalige `setOpen(true)` aus. Danach bestimmt wieder `open`/das Toggle.
  const prevActiveKeyRef = useRef<string | null>(activeKey);
  useEffect(() => {
    const becameActive = activeKey === group.key && prevActiveKeyRef.current !== group.key;
    prevActiveKeyRef.current = activeKey;
    if (!becameActive) return;
    const t = setTimeout(() => setOpen(true), 0);
    return () => clearTimeout(t);
  }, [activeKey, group.key]);

  if (group.href !== undefined && group.items.length === 0) {
    return (
      <ItemLink
        item={{ href: group.href, label: group.label, icon: group.icon, exact: true }}
        active={pathname === group.href}
        collapsed={collapsed}
        badge={0}
        onNavigate={onNavigate}
      />
    );
  }

  // Eingeklappte (nur-Icons-)Sidebar zeigt Gruppen immer offen (kein Header/Chevron), ausser den
  // anfangs eingeklappten: die bekommen dort einen Symbolknopf. `aria-expanded` spiegelt den
  // tatsaechlich sichtbaren Zustand.
  const effectiveOpen = open || (collapsed && !defaultCollapsed);
  const itemsId = `nav-group-${group.key}-items`;
  // Zaehler einer zugeklappten Gruppe stehen an ihrer Ueberschrift, damit nichts unbemerkt liegen bleibt.
  const hiddenClarify = !effectiveOpen && group.items.some((i) => i.badge === "clarify");

  return (
    <div className="space-y-0.5">
      {!collapsed && (
        <button
          type="button"
          onClick={toggleOpen}
          aria-expanded={effectiveOpen}
          aria-controls={itemsId}
          className="flex w-full items-center justify-between rounded-md px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-ink-muted hover:text-ink-soft"
        >
          <span>{group.label}</span>
          <span className="flex items-center gap-1.5">
            {hiddenClarify && <ClarifyBadge collapsed={false} />}
            <NavIcon name="chevron-right" className={`h-3 w-3 shrink-0 transition-transform ${effectiveOpen ? "rotate-90" : ""}`} />
          </span>
        </button>
      )}
      {collapsed && <div className="my-2 border-t border-rule" />}
      {collapsed && defaultCollapsed && (
        <button
          type="button"
          onClick={toggleOpen}
          aria-expanded={effectiveOpen}
          aria-controls={itemsId}
          aria-label={group.label}
          title={group.label}
          className="relative flex min-h-9 w-full items-center rounded-md px-2 text-ink-muted hover:bg-well hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-pen"
        >
          <NavIcon name={effectiveOpen ? "chevron-up" : group.icon} className="h-4 w-4 shrink-0" />
          {hiddenClarify && <ClarifyBadge collapsed />}
        </button>
      )}
      {effectiveOpen && (
        <div id={itemsId} className="space-y-0.5">
          {group.items.map((item) => {
            const isActive = itemMatches(item, pathname, search);
            const showSettings = item.href === "/einstellungen" && isActive && !collapsed;
            return (
              <div key={item.href}>
                <ItemLink item={item} active={isActive} collapsed={collapsed} badge={unreadCount} onNavigate={onNavigate} />
                {showSettings && (
                  <div className="mt-0.5 space-y-1" role="group" aria-label="Einstellungen">
                    {SETTINGS_GROUPS.map((sg) => (
                      <div key={sg.label} className="space-y-0.5">
                        <div className="pl-9 pr-2 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-ink-muted">{sg.label}</div>
                        {sg.keys.map((k) => {
                          const s = SETTINGS_ITEMS.find((i) => i.key === k);
                          return s ? <ItemLink key={s.href} item={s} active={itemMatches(s, pathname, search)} collapsed={false} badge={0} onNavigate={onNavigate} indent /> : null;
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
