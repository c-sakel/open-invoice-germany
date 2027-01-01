"use client";

/** Kostenstelle eines gespeicherten Belegs waehlen; jede Wahl wird sofort gespeichert. Ohne Kostenstellen erscheint nichts. */
import { useId, useState } from "react";
import { assignCostCenterAction, type CostCenterDocKind } from "@/app/actions/cost-centers";
import { useMayEdit } from "@/components/auth/RoleProvider";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";
import type { CostCenterOption } from "@/domain/cost-center/manage";
import { CostCenterSelect } from "./CostCenterSelect";
import { optionText } from "./cost-center-ui";

interface Props {
  kind: CostCenterDocKind;
  docId: string;
  current: string | null;
  options: readonly CostCenterOption[];
  /** Vorgeschlagene Kostenstelle (Id), nur solange keine gewaehlt ist. */
  suggestion?: string | null;
  hint?: string;
}

export function CostCenterPicker({ kind, docId, current, options, suggestion = null, hint }: Props) {
  const id = useId();
  const mayEdit = useMayEdit();
  const { run, pending, note } = useAction();
  const [value, setValue] = useState(current ?? "");
  const [seen, setSeen] = useState(current);
  // Von aussen geaendert (anderer Reiter, neu geladen): der gespeicherte Stand gilt.
  if (seen !== current) {
    setSeen(current);
    setValue(current ?? "");
  }
  if (options.length === 0) return null;
  const proposed = value === "" ? options.find((o) => o.id === suggestion && !o.archived) : undefined;

  function choose(next: string) {
    const before = value;
    setValue(next);
    run(
      () => assignCostCenterAction(kind, docId, next === "" ? null : next),
      (r) => {
        if (!r.ok) setValue(before);
      },
    );
  }

  if (!mayEdit) {
    const chosen = options.find((o) => o.id === current);
    return chosen ? (
      <p className="text-sm">
        <span className="text-ink-muted">Kostenstelle:</span> <span className="text-ink">{optionText(chosen)}</span>
      </p>
    ) : null;
  }
  return (
    <section aria-label="Kostenstelle" className="space-y-2 card px-5 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <label htmlFor={id} className="font-medium text-ink-soft">
          Kostenstelle
        </label>
        <div className="min-w-48 flex-1 sm:max-w-72">
          <CostCenterSelect id={id} value={value} onChange={choose} options={options} disabled={pending} />
        </div>
      </div>
      {proposed ? (
        <p className="flex flex-wrap items-center gap-2 text-ink-soft">
          Vorschlag: {proposed.label}
          <Button variant="secondary" size="sm" disabled={pending} onClick={() => choose(proposed.id)}>
            Übernehmen
          </Button>
        </p>
      ) : null}
      {note ? (
        <p role={note.ok ? "status" : "alert"} className={note.ok ? "text-xs text-ink-muted" : "text-xs text-stamp"}>
          {note.text}
        </p>
      ) : hint ? (
        <p className="text-xs text-ink-muted">{hint}</p>
      ) : null}
    </section>
  );
}
