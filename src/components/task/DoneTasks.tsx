"use client";

/** Zuletzt erledigte Aufgaben, eingeklappt. */
import { reopenTaskAction } from "@/app/actions/task";
import { CollapsibleSection } from "@/components/detail/CollapsibleSection";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";

export interface DoneTaskItem {
  id: string;
  title: string;
  /** "Am 04.01.2027 von ..." */
  info: string;
}

export function DoneTasks({ tasks, limit }: { tasks: DoneTaskItem[]; limit: number }) {
  const { run, pending, note } = useAction();
  if (tasks.length === 0 && note === null) return null;
  return (
    <CollapsibleSection title="Erledigt" summary={tasks.length === limit ? `die letzten ${limit}` : String(tasks.length)}>
      <ActionNote note={note} />
      <ul className="divide-y divide-rule text-sm">
        {tasks.map((t) => (
          <li key={t.id} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <p className="text-ink">{t.title}</p>
              <p className="text-xs text-ink-muted">{t.info}</p>
            </div>
            <Button variant="quiet" size="sm" className="min-h-11 shrink-0" disabled={pending} onClick={() => run(() => reopenTaskAction(t.id))}>
              Wieder öffnen
            </Button>
          </li>
        ))}
      </ul>
    </CollapsibleSection>
  );
}
