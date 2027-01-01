// src/components/shell/BottomNav.tsx
"use client";

import Link from "next/link";
import { useGrant } from "@/components/auth/RoleProvider";
import { canAccess, pageScope } from "@/lib/auth/access-routes";
import { canWrite, toGrant, type Grant, type Role } from "@/lib/auth/roles";
import { itemMatches, MOBILE_NAV, NAV_GROUPS, type NavItem } from "@/lib/nav";
import { NavIcon } from "./NavIcons";
import { navGroupsFor } from "./Sidebar";
import { useNavLocation, useShell } from "./ShellProvider";

const ITEM = "flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-pen";

/** Die vier Hauptziele. Ist eins gesperrt, ruecken erlaubte Seiten nach: zuerst, was das Konto bearbeiten darf (z. B. "Zeiten"). */
export function mobileItemsFor(who: Role | Grant): NavItem[] {
  // Eine Rolle mit eigener Startseite beginnt dort.
  const own = NAV_GROUPS[0]!.items.filter((i) => i.onlyRole === toGrant(who).role);
  const main = [...own, ...MOBILE_NAV.filter((i) => canAccess(who, i.href))];
  if (main.length === MOBILE_NAV.length) return main;
  const edits = (i: NavItem) => canWrite(who, ...(pageScope(i.href) ?? []));
  const other = navGroupsFor(who, false)
    .filter((g) => g.key !== "einstellungen" && g.key !== "home")
    .flatMap((g) => {
      const head = g.items.find((i) => i.href === g.href)!;
      // Unterwegs zaehlt die Uhr, nicht die Projektliste.
      const times = g.items.find((i) => i.href === "/zeiten");
      if (times) return [times, head];
      const first = edits(head) ? undefined : g.items.find(edits);
      return first ? [head, first] : [head];
    });
  const [home, ...rest] = [...main, ...other.filter((i) => !main.some((m) => m.href === i.href))];
  // Ein Konto ohne jede Freigabe sieht nur das Menue.
  return [...(home ? [home] : []), ...rest.filter(edits), ...rest.filter((i) => !edits(i))].slice(0, MOBILE_NAV.length);
}

/** Untere Leiste am Handy: die vier wichtigsten Ziele und das Menue. Ihre Hoehe steht als `--bottom-nav` in globals.css. */
export function BottomNav() {
  const grant = useGrant();
  const items = mobileItemsFor(grant);
  const { menuOpen, setMenuOpen } = useShell();
  const { pathname, search } = useNavLocation();
  return (
    <nav
      data-bottom-nav
      aria-label="Schnellzugriff"
      className="fixed inset-x-0 bottom-0 z-30 grid auto-cols-fr grid-flow-col bg-sheet/85 shadow-float backdrop-blur-xl pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] print:hidden lg:hidden"
    >
      {items.map((item) => {
        const active = itemMatches(item, pathname, search);
        return (
          <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined} className={`${ITEM} ${active ? "font-semibold text-pen" : "text-ink-muted"}`}>
            {item.icon && <NavIcon name={item.icon} className="h-5 w-5" />}
            <span className="max-w-full truncate px-0.5">{item.label}</span>
          </Link>
        );
      })}
      <button type="button" onClick={() => setMenuOpen(true)} aria-haspopup="dialog" aria-expanded={menuOpen} className={`${ITEM} text-ink-soft`}>
        <NavIcon name="menu" className="h-5 w-5" />
        <span>Menü</span>
      </button>
    </nav>
  );
}
