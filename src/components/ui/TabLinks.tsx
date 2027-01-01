"use client";

import Link from "next/link";
import { useActiveTab } from "./use-active-tab";

export interface TabLink {
  key: string;
  label: string;
  href: string;
}

/** Reiter innerhalb einer Seite als Links; am Handy einzeilig zum Wischen. */
export function TabLinks({ tabs, active, label }: { tabs: readonly TabLink[]; active: string; label: string }) {
  const ref = useActiveTab(active);
  return (
    <nav ref={ref} aria-label={label} className="flex gap-5 overflow-x-auto whitespace-nowrap border-b border-rule text-sm [scrollbar-width:none] print:hidden">
      {tabs.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.key === active ? "page" : undefined}
          className={`-mb-px inline-flex min-h-10 shrink-0 items-center border-b-2 px-0.5 font-semibold transition-colors ${
            t.key === active ? "border-pen text-pen" : "border-transparent text-ink-muted hover:text-ink"
          }`}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
