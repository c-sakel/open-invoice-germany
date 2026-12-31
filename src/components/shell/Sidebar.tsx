// src/components/shell/Sidebar.tsx
"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { NAV_GROUPS, type NavGroup } from "@/lib/nav";
import { canAccess, settingsHome } from "@/lib/auth/access-routes";
import type { Role } from "@/lib/auth/roles";
import { useRole } from "@/components/auth/RoleProvider";
import { LogoutButton } from "@/components/LogoutButton";
import type { Brand } from "@/domain/settings/brand";
import type { UpdateNotice } from "@/domain/system/update-check";
import { CreateMenu } from "./CreateMenu";
import { NavIcon } from "./NavIcons";
import { SearchTrigger } from "./SearchTrigger";
import { SidebarGroup } from "./SidebarGroup";
import { UpdateBadge } from "./UpdateBadge";
import { PrivacyToggle, ThemeToggle } from "./ViewToggles";
import { useNavLocation } from "./ShellProvider";

const COLLAPSED_KEY = "oig.sidebar.collapsed";

/** Menue fuer eine Rolle: nur Seiten, die sie oeffnen darf; ein Bereich fuehrt dann auf seine erste erlaubte Seite. */
export function navGroupsFor(role: Role, showStock: boolean): NavGroup[] {
  return NAV_GROUPS.flatMap((g) => {
    if (g.key === "einstellungen") return [{ ...g, href: settingsHome(role) }];
    const items = g.items.filter((i) => (showStock || !i.onlyWithStock) && canAccess(role, i.href));
    const first = items[0];
    return first ? [{ ...g, items, href: items.some((i) => i.href === g.href) ? g.href : first.href }] : [];
  });
}

interface Props {
  orgName: string;
  unreadCount: number;
  appVersion: string;
  /** Neuere Version verfuegbar (vom Scheduler geprueft), sonst null. */
  update: UpdateNotice | null;
  brand: Brand;
  /** Menuepunkt "Lager" zeigen. */
  showStock?: boolean;
  /** Drawer-Modus (mobil): Sidebar liegt als Overlay, Klick auf Link schliesst. */
  drawer?: boolean;
  onClose?: () => void;
}

export function Sidebar({ orgName, unreadCount, appVersion, update, brand, showStock = false, drawer = false, onClose }: Props) {
  const role = useRole();
  const { pathname, search: searchStr } = useNavLocation();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    // localStorage nur im Effekt (SSR-sicher); setState per setTimeout(0) wie NotificationBell.
    const t = setTimeout(() => {
      try {
        setCollapsed(!drawer && localStorage.getItem(COLLAPSED_KEY) === "1");
      } catch {
        // kein Storage (privater Modus) — ausgeklappt bleiben
      }
    }, 0);
    return () => clearTimeout(t);
  }, [drawer]);

  function toggleCollapsed() {
    setCollapsed((v) => {
      try {
        localStorage.setItem(COLLAPSED_KEY, v ? "0" : "1");
      } catch {
        // ignorieren
      }
      return !v;
    });
  }

  const width = collapsed ? "w-16" : "w-60";

  return (
    <aside className={`flex h-full ${width} shrink-0 flex-col border-r border-rule bg-paper transition-[width]`} aria-label="Hauptnavigation">
      <div className="flex items-center gap-2 px-3 py-3">
        <Link href="/" className="flex min-w-0 items-center gap-2 font-semibold tracking-tight" onClick={onClose}>
          {brand.hasAppLogo ? (
            // eslint-disable-next-line @next/next/no-img-element -- kein optimierbares statisches Asset (Route liefert dynamisch aus der DB)
            <img src="/api/branding/appLogo" alt={brand.appName} className="h-7 w-auto shrink-0" />
          ) : (
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-pen text-sm font-bold text-on-accent">{brand.appShortName}</span>
          )}
          {/* Betreiber-Ruling (2026-09-09): mit hinterlegtem Logo NUR das Bild, kein
              zusaetzlicher Name daneben — der Name bleibt fuer Screenreader am `alt` des
              Bilds. Ohne Logo unveraendert Kuerzel-Kachel + Name. */}
          {!collapsed && !brand.hasAppLogo && <span className="min-w-0 truncate">{brand.appName}</span>}
        </Link>
        {drawer && (
          <button type="button" aria-label="Menü schließen" onClick={onClose} className="ml-auto rounded-md p-1 text-ink-muted hover:bg-well hover:text-ink-soft">
            <NavIcon name="close" />
          </button>
        )}
      </div>

      <div className={`flex gap-2 px-3 pb-3 ${collapsed ? "flex-col items-center" : "items-center"}`}>
        {collapsed ? <SearchTrigger compact /> : <SearchTrigger />}
        <CreateMenu onNavigate={onClose} />
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-4">
        {navGroupsFor(role, showStock).map((g) => (
          <SidebarGroup key={g.key} group={g} pathname={pathname} search={searchStr} collapsed={collapsed} unreadCount={unreadCount} onNavigate={onClose} />
        ))}
      </nav>

      <div className="sticky bottom-0 border-t border-rule bg-paper px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 text-xs text-ink-muted">
        {!collapsed && orgName && (
          <div className="mb-2 truncate font-medium text-ink-soft" title={orgName}>
            {orgName}
          </div>
        )}
        {(!collapsed || update) && (
          <div className={`mb-2 flex flex-wrap items-center gap-2 text-[11px] text-ink-muted ${collapsed ? "justify-center" : ""}`}>
            {!collapsed && <span>v{appVersion}</span>}
            {update && <UpdateBadge notice={update} collapsed={collapsed} />}
          </div>
        )}
        <div className={`flex items-center ${collapsed ? "flex-col" : "gap-0.5"}`}>
          <span className={collapsed ? "" : "mr-auto"}>
            <LogoutButton iconOnly={collapsed} />
          </span>
          <PrivacyToggle />
          <ThemeToggle />
          {!drawer && (
            <button type="button" onClick={toggleCollapsed} aria-label={collapsed ? "Navigation ausklappen" : "Navigation einklappen"} title={collapsed ? "Navigation ausklappen" : "Navigation einklappen"} className="grid h-9 w-9 place-items-center rounded-md text-ink-muted hover:bg-well hover:text-ink">
              <NavIcon name={collapsed ? "chevron-right" : "chevron-left"} />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
