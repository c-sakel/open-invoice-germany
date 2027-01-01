// src/components/shell/BottomNav.tsx
"use client";

import Link from "next/link";
import { useRole } from "@/components/auth/RoleProvider";
import { canAccess } from "@/lib/auth/access-routes";
import { itemMatches, MOBILE_NAV } from "@/lib/nav";
import { NavIcon } from "./NavIcons";
import { useNavLocation, useShell } from "./ShellProvider";

const ITEM = "flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-pen";

/** Untere Leiste am Handy: die vier wichtigsten Ziele und das Menue. Ihre Hoehe steht als `--bottom-nav` in globals.css. */
export function BottomNav() {
  const role = useRole();
  const { menuOpen, setMenuOpen } = useShell();
  const { pathname, search } = useNavLocation();
  return (
    <nav
      data-bottom-nav
      aria-label="Schnellzugriff"
      className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 bg-sheet/85 shadow-float backdrop-blur-xl pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] print:hidden lg:hidden"
    >
      {MOBILE_NAV.filter((i) => canAccess(role, i.href)).map((item) => {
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
