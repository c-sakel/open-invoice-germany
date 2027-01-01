"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useState, type ReactNode } from "react";
import { useGrant } from "@/components/auth/RoleProvider";
import { inputCls } from "@/components/forms/fields";
import { canAccess } from "@/lib/auth/access-routes";
import { searchCatalog } from "./catalog";

/** Karten aller Auswertungen mit Suche. `previews`: eine Zahl je Karte, am Server gerechnet und nachgeladen. */
export function ReportCatalog({ previews, accounting }: { previews: Readonly<Record<string, ReactNode>>; accounting: boolean }) {
  const [q, setQ] = useState("");
  const grant = useGrant();
  const groups = searchCatalog(q)
    .map((g) => ({ ...g, cards: g.cards.filter((c) => canAccess(grant, c.href)) }))
    .filter((g) => g.cards.length > 0);
  return (
    <div className="space-y-7">
      <label className="flex max-w-xl flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">Auswertung suchen</span>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} maxLength={100} placeholder="Zum Beispiel BWA, OP-Liste oder Umsatz" className={`w-full ${inputCls}`} />
      </label>
      {groups.length === 0 ? <p role="status" className="text-sm text-ink-muted">Dazu gibt es keine Auswertung. Versuche ein anderes Wort.</p> : null}
      {groups.map((g) => (
        <section key={g.key} aria-labelledby={`gruppe-${g.key}`}>
          <h2 id={`gruppe-${g.key}`} className="mb-3 text-[1.0625rem] font-semibold tracking-tight text-ink">{g.title}</h2>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {g.cards.map((c) => {
              const locked = c.needsAccounting && !accounting;
              return (
                <li key={c.key} data-card={c.key} className="min-w-0">
                  <AllowedLink href={c.href} className="card flex h-full min-h-24 flex-col gap-1 p-4 transition-shadow hover:ring-1 hover:ring-pen">
                    <span className="font-semibold text-ink">{c.title}</span>
                    <span className="text-sm text-ink-soft">{c.text}</span>
                    <span className="mt-auto pt-1.5 text-sm text-ink-muted">{locked ? "Braucht die Buchhaltung" : previews[c.key]}</span>
                  </AllowedLink>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
