// src/components/shell/SidebarGroup.tsx
"use client";

import Link from "next/link";
import { useGrant } from "@/components/auth/RoleProvider";
import { canAccess } from "@/lib/auth/access-routes";
import { activeGroupKey, itemMatches, SETTINGS_GROUPS, SETTINGS_ITEMS, type NavGroup, type NavItem } from "@/lib/nav";
import { ClarifyBadge } from "./ClarifyBadge";
import { NavIcon } from "./NavIcons";
import { UnreadBadge } from "./UnreadBadge";

interface Props {
  group: NavGroup;
  pathname: string;
  search: string;
  collapsed: boolean;
  unreadCount: number;
  onNavigate?: () => void;
}

type Badge = NonNullable<NavItem["badge"]>;

function NavBadge({ badge, collapsed, unreadCount }: { badge: Badge; collapsed: boolean; unreadCount: number }) {
  if (badge === "notifications") return <UnreadBadge collapsed={collapsed} initialCount={unreadCount} />;
  return <ClarifyBadge collapsed={collapsed} kind={badge === "receipts" ? "receipts" : "clarify"} />;
}

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-pen";

/** Unterseite des gerade benutzten Bereichs. */
function SubLink({ item, active, unreadCount, onNavigate }: { item: NavItem; active: boolean; unreadCount: number; onNavigate?: () => void }) {
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={`flex min-h-9 items-center gap-2 rounded-md py-1 pl-3 pr-2 text-[0.9375rem] transition-colors duration-150 lg:min-h-9 ${FOCUS} ${active ? "font-semibold text-pen" : "text-ink-muted hover:bg-well hover:text-ink"}`}
    >
      <span className="truncate">{item.label}</span>
      {item.badge && <NavBadge badge={item.badge} collapsed={false} unreadCount={unreadCount} />}
    </Link>
  );
}

/** Ein Bereich des Menüs: Link auf seine Hauptseite; seine übrigen Seiten stehen nur darunter, solange er benutzt wird. */
export function SidebarGroup({ group, pathname, search, collapsed, unreadCount, onNavigate }: Props) {
  const grant = useGrant();
  const isActiveGroup = activeGroupKey(pathname, search) === group.key;
  const subItems = group.items.filter((i) => i.href !== group.href && (!i.hidden || itemMatches(i, pathname, search)));
  const mainActive = group.items.some((i) => i.href === group.href && itemMatches(i, pathname, search));
  const showSettings = group.key === "einstellungen" && isActiveGroup && !collapsed;
  const open = isActiveGroup && !collapsed;
  // Zaehler der Unterseiten stehen am Bereich, solange die Unterseiten nicht zu sehen sind.
  const badges = open ? [] : group.items.flatMap((i) => (i.badge ? [i.badge] : []));

  return (
    <div>
      <Link
        href={group.href}
        onClick={onNavigate}
        title={collapsed ? group.label : undefined}
        aria-label={collapsed ? group.label : undefined}
        aria-current={mainActive ? "page" : undefined}
        className={`relative flex min-h-11 items-center gap-3 rounded-md px-3 text-base font-medium transition-colors duration-150 ${FOCUS} ${
          isActiveGroup ? "font-semibold text-pen" : "text-ink-soft hover:bg-well hover:text-ink"
        }`}
      >
        {/* Weisse Markierung; gleitet beim Bereichswechsel (use-sliding-mark). */}
        {isActiveGroup && <span data-nav-mark aria-hidden="true" className="absolute inset-0 rounded-md bg-sheet shadow-card" />}
        <NavIcon name={group.icon} className="relative h-5 w-5 shrink-0" />
        {!collapsed && <span className="relative truncate">{group.label}</span>}
        {badges.length > 0 && (
          <span className="relative ml-auto flex items-center gap-1">
            {badges.map((b) => (
              <NavBadge key={b} badge={b} collapsed={collapsed} unreadCount={unreadCount} />
            ))}
          </span>
        )}
      </Link>
      {open && subItems.length > 0 && (
        <div role="group" aria-label={group.label} className="my-1 ml-7 space-y-0.5 pl-1">
          {subItems.map((item) => (
            <SubLink key={item.href} item={item} active={itemMatches(item, pathname, search)} unreadCount={unreadCount} onNavigate={onNavigate} />
          ))}
        </div>
      )}
      {showSettings && (
        <div role="group" aria-label="Einstellungen" className="my-1 ml-7 space-y-1 pl-1">
          {SETTINGS_GROUPS.map((sg) => {
            const items = sg.keys.flatMap((k) => SETTINGS_ITEMS.filter((i) => i.key === k && canAccess(grant, i.href)));
            if (items.length === 0) return null;
            return (
              <div key={sg.label}>
                <div className="pl-3 pr-2 pt-2 text-xs font-semibold text-ink-muted">{sg.label}</div>
                {items.map((s) => (
                  <SubLink key={s.href} item={s} active={itemMatches(s, pathname, search)} unreadCount={0} onNavigate={onNavigate} />
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
