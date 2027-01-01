"use client";

/** Projekt eines gespeicherten Belegs wählen; jede Wahl wird sofort gespeichert. Ohne aktive Projekte erscheint nichts. */
import Link from "next/link";
import { useId, useState } from "react";
import { assignProjectAction, type ProjectDocKind } from "@/app/actions/projects";
import { useMayEdit } from "@/components/auth/RoleProvider";
import { useAction } from "@/components/ui/use-action";
import { fittingProjects, type ProjectOption } from "@/domain/project/label";
import { PROJECT_DOC_SCOPE } from "@/lib/auth/entity-areas";
import { ProjectSelect } from "./ProjectSelect";

interface Props {
  kind: ProjectDocKind;
  docId: string;
  current: string | null;
  options: readonly ProjectOption[];
  /** Kunde des Belegs: nur passende Projekte anbieten. */
  customerId?: string | null;
}

export function ProjectPicker({ kind, docId, current, options, customerId = null }: Props) {
  const id = useId();
  const mayEdit = useMayEdit(...PROJECT_DOC_SCOPE[kind]);
  const { run, pending, note } = useAction();
  const [value, setValue] = useState(current ?? "");
  const [seen, setSeen] = useState(current);
  // Von aussen geaendert (anderer Reiter, neu geladen): der gespeicherte Stand gilt.
  if (seen !== current) {
    setSeen(current);
    setValue(current ?? "");
  }
  const shown = fittingProjects(options, customerId, current);
  if (shown.length === 0) return null;
  const chosen = options.find((o) => o.id === value);
  const open = chosen && (
    <Link href={`/projekte/${chosen.id}`} className="inline-flex min-h-8 items-center font-medium text-pen hover:underline">
      {mayEdit ? "Projekt öffnen" : chosen.label}
    </Link>
  );

  if (!mayEdit) {
    return open ? (
      <p className="flex items-center gap-1.5 text-sm">
        <span className="text-ink-muted">Projekt:</span> {open}
      </p>
    ) : null;
  }
  function choose(next: string) {
    const before = value;
    setValue(next);
    run(
      () => assignProjectAction(kind, docId, next === "" ? null : next),
      (r) => {
        if (!r.ok) setValue(before);
      },
    );
  }
  return (
    <section aria-label="Projekt" className="card px-5 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <label htmlFor={id} className="font-medium text-ink-soft">
          Projekt
        </label>
        <div className="min-w-48 flex-1 sm:max-w-72">
          <ProjectSelect id={id} value={value} onChange={choose} options={shown} disabled={pending} />
        </div>
      </div>
      {open}
      {note && (
        <p role={note.ok ? "status" : "alert"} className={note.ok ? "text-xs text-ink-muted" : "text-xs text-stamp"}>
          {note.text}
        </p>
      )}
    </section>
  );
}
