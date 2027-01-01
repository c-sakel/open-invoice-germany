"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { chipClass } from "@/components/ui/chip";

/**
 * Status-Filter (runde Knoepfe) ueber einer Liste (Phase 13a, §40) — Links auf `?status=…` (anderer Name: `param`; der
 * Wert `allValue` steht nicht in der Adresse). `offset` und `page` fallen
 * beim Tabwechsel weg (neue Auswahl beginnt auf Seite 1), alle uebrigen Filter bleiben.
 * `count: null` zeigt keine Zahl — z. B. wenn der Zaehler mangels Daten nicht berechenbar
 * ist: lieber keine Zahl als eine falsche (der Abrechnungsstand-Index hat seit Phase 17c keine Obergrenze mehr).
 */
export interface StatusTab {
  value: string;
  label: string;
  count?: number | null;
}

export function StatusTabs({
  basePath,
  searchParams,
  tabs,
  active,
  param = "status",
  allValue = "all",
}: {
  basePath: string;
  searchParams: Record<string, string | undefined>;
  tabs: StatusTab[];
  active: string;
  param?: string;
  allValue?: string;
}) {
  function hrefFor(value: string): string {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(searchParams)) {
      if (v && k !== "offset" && k !== "page" && k !== param) params.set(k, v);
    }
    if (value !== allValue) params.set(param, value);
    return params.toString() ? `${basePath}?${params.toString()}` : basePath;
  }

  const activeRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    // Aktiven Tab in der einzeiligen, scrollbaren Leiste sichtbar halten (mobil).
    activeRef.current?.scrollIntoView?.({ inline: "center", block: "nearest" });
  }, [active]);

  return (
    <nav aria-label="Status" className="flex snap-x gap-2 -mx-1 overflow-x-auto whitespace-nowrap px-1 pb-4 pt-1 mb-0">
      {tabs.map((tab) => {
        const isActive = tab.value === active;
        return (
          <Link
            key={tab.value}
            href={hrefFor(tab.value)}
            ref={isActive ? activeRef : undefined}
            aria-current={isActive ? "page" : undefined}
            className={`snap-center ${chipClass(isActive)}`}
          >
            {tab.label}
            {tab.count != null && <span className={`ml-1.5 text-[0.8125rem] tabular-nums ${isActive ? "" : "text-ink-muted"}`}>{tab.count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
