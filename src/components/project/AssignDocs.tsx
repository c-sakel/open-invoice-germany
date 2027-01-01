"use client";

/** „Zuordnen“ auf der Projektseite: vorhandene Belege, Rechnungen oder Angebote ohne Projekt suchen und mit einem Klick holen. */
import { useState } from "react";
import { assignProjectAction, type ProjectDocKind } from "@/app/actions/projects";
import { useMayEdit } from "@/components/auth/RoleProvider";
import { fieldCls } from "@/components/travel/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";
import type { AssignableDoc } from "@/domain/project/docs";
import { PROJECT_DOC_SCOPE } from "@/lib/auth/entity-areas";

const SHOWN = 8;
export interface AssignGroup {
  kind: ProjectDocKind;
  docs: AssignableDoc[];
}

export function AssignDocs({ projectId, groups, label, searchLabel }: { projectId: string; groups: AssignGroup[]; /** Text des Knopfs. */ label: string; searchLabel: string }) {
  const mayEdit = useMayEdit(...groups.flatMap((g) => PROJECT_DOC_SCOPE[g.kind]));
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const { run, pending, note } = useAction();
  if (!mayEdit) return null;
  const words = q.toLocaleLowerCase("de").split(/\s+/).filter(Boolean);
  const all = groups.flatMap((g) => g.docs.map((d) => ({ ...d, kind: g.kind })));
  const hits = all.filter((d) => {
    const text = `${d.title} ${d.detail} ${d.amount}`.toLocaleLowerCase("de");
    return words.every((w) => text.includes(w));
  });
  if (!open) {
    return (
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        {label}
      </Button>
    );
  }
  return (
    <div className="w-full space-y-3 rounded-[var(--radius-card)] bg-well p-3 text-sm">
      <div className="flex items-center gap-2">
        <input type="search" autoFocus aria-label={searchLabel} placeholder={searchLabel} className={fieldCls} value={q} onChange={(e) => setQ(e.target.value)} />
        <Button variant="quiet" onClick={() => setOpen(false)}>
          Fertig
        </Button>
      </div>
      <ActionNote note={note} />
      {hits.length === 0 && <p className="text-ink-soft">{all.length === 0 ? "Hier gibt es nichts ohne Projekt." : "Nichts gefunden."}</p>}
      <ul className="divide-y divide-rule">
        {hits.slice(0, SHOWN).map((d) => (
          <li key={d.id} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-ink [overflow-wrap:anywhere]">{d.title}</p>
              <p className="text-[0.8125rem] text-ink-muted [overflow-wrap:anywhere]">{d.detail}</p>
            </div>
            <span className="shrink-0 tabular-nums text-ink-soft">{d.amount}</span>
            <Button variant="secondary" size="sm" disabled={pending} aria-label={`${d.title} zuordnen`} onClick={() => run(() => assignProjectAction(d.kind, d.id, projectId))}>
              Zuordnen
            </Button>
          </li>
        ))}
      </ul>
      {hits.length > SHOWN && <p className="text-xs text-ink-muted">{hits.length - SHOWN} weitere. Such nach Name, Nummer oder Betrag.</p>}
    </div>
  );
}
