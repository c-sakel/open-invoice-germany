"use client";

import Link from "next/link";
import { useState } from "react";
import { useGrant } from "@/components/auth/RoleProvider";
import { inputCls } from "@/components/forms/fields";
import { canAccess } from "@/lib/auth/access-routes";
import { findFeatures, findNotIncluded, type Feature } from "@/lib/features";

/** Anfangsbuchstabe ohne Umlautpunkte. */
const letter = (f: Feature) => f.label.normalize("NFD").charAt(0).toUpperCase();

export function FeatureList() {
  const [q, setQ] = useState("");
  const grant = useGrant();
  const searching = q.trim() !== "";
  const hits = findFeatures(q).filter((f) => canAccess(grant, f.href));
  const missing = findNotIncluded(q);
  const groups = new Map<string, Feature[]>();
  for (const f of hits) {
    const key = searching ? "Treffer" : letter(f);
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return (
    <div className="space-y-7">
      <label className="flex max-w-xl flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">Was suchst du?</span>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} maxLength={100} placeholder="Zum Beispiel Storno, BWA oder Kassenbuch" className={`w-full ${inputCls}`} />
      </label>
      {hits.length === 0 && missing.length === 0 ? <p role="status" className="text-sm text-ink-muted">Dazu gibt es nichts. Versuche ein anderes Wort.</p> : null}
      {[...groups].map(([key, list]) => (
        <section key={key} aria-labelledby={`abschnitt-${key}`}>
          <h2 id={`abschnitt-${key}`} className="mb-3 text-[1.0625rem] font-semibold tracking-tight text-ink">{key}</h2>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {list.map((f) => (
              <li key={f.label} className="min-w-0">
                <Link href={f.href} className="card flex h-full flex-col gap-1 p-4 transition-shadow hover:ring-1 hover:ring-pen">
                  <span className="font-semibold text-ink [overflow-wrap:anywhere]">{f.label}</span>
                  <span className="text-sm text-ink-soft">{f.text}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {missing.length === 0 ? null : (
        <section aria-labelledby="nicht-enthalten">
          <h2 id="nicht-enthalten" className="mb-3 text-[1.0625rem] font-semibold tracking-tight text-ink">Nicht enthalten</h2>
          <dl className="space-y-3 text-sm">
            {missing.map((n) => (
              <div key={n.label}>
                <dt className="font-medium text-ink">{n.label}</dt>
                <dd className="text-ink-soft">{n.text}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}
