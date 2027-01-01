"use client";

/** Verzeichnis der Adressen: Suche ueber Adresse und Beschreibung, sonst je Arbeitsbereich zum Aufklappen. */
import Link from "next/link";
import { useDeferredValue, useState } from "react";
import type { DocGroup, DocOp } from "@/api/doc-view";
import { inputCls } from "@/components/forms/fields";
import { MethodTag } from "./MethodTag";

const fold = (s: string) => s.toLowerCase().replaceAll("ä", "ae").replaceAll("ö", "oe").replaceAll("ü", "ue").replaceAll("ß", "ss");

function Rows({ ops }: { ops: DocOp[] }) {
  return (
    <ul className="divide-y divide-rule">
      {ops.map((op) => (
        <li key={op.id}>
          <Link prefetch={false} href={`/einstellungen/api/doku?op=${encodeURIComponent(op.id)}`} className="group flex min-h-11 flex-col justify-center gap-x-3 gap-y-0.5 py-2 text-sm sm:flex-row sm:items-baseline sm:justify-start">
            <span className="flex min-w-0 items-baseline gap-2 sm:w-[24rem] sm:shrink-0">
              <MethodTag method={op.method} />
              <span className="min-w-0 font-mono text-[0.8125rem] text-ink [overflow-wrap:anywhere] group-hover:text-pen">{op.path.replace("/api/v1", "")}</span>
            </span>
            <span className="min-w-0 text-ink-soft">{op.summary}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function DocList({ groups }: { groups: DocGroup[] }) {
  const [q, setQ] = useState("");
  const query = useDeferredValue(q);
  const words = fold(query).split(/\s+/).filter(Boolean);
  const hits = words.length ? groups.flatMap((g) => g.ops.filter((op) => words.every((w) => fold(`${op.id} ${op.more ?? op.summary} ${g.label}`).includes(w)))) : null;
  return (
    <div className="space-y-4">
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">Suche</span>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="z. B. Rechnung senden oder Contact" className={inputCls} />
      </label>
      {hits ? (
        <div>
          <p role="status" className="text-sm text-ink-muted">
            {hits.length === 0 ? "Nichts gefunden. Probier ein anderes Wort." : hits.length === 1 ? "1 Treffer" : `${hits.length} Treffer`}
          </p>
          <Rows ops={hits.slice(0, 80)} />
        </div>
      ) : (
        <div className="divide-y divide-rule border-y border-rule">
          {groups.map((g) => (
            <details key={g.label} className="group/area">
              <summary className="flex min-h-12 cursor-pointer items-center justify-between gap-3 py-2 text-[0.9375rem] font-semibold text-ink">
                <span className="flex items-center gap-2">
                  <span aria-hidden="true" className="text-ink-muted transition-transform group-open/area:rotate-90">›</span>
                  {g.label}
                </span>
                <span className="text-sm font-normal text-ink-muted">{g.ops.length}</span>
              </summary>
              <div className="pb-3">
                <Rows ops={g.ops} />
              </div>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}
