"use client";

/** Offene Aufgaben in Gruppen: abhaken mit einem Klick, zuruecknehmen, aendern, loeschen. */
import { AllowedLink } from "@/components/auth/AllowedLink";
import Link from "next/link";
import { useRef, useState } from "react";
import { completeTaskAction, deleteTaskAction, reopenTaskAction } from "@/app/actions/task";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";
import { dueLabel, REPEAT_LABEL } from "@/domain/task/due";
import type { ProjectOption } from "@/domain/project/label";
import type { TaskRow } from "@/domain/task/tasks";
import { TaskForm } from "./TaskForm";

export interface TaskGroup {
  key: string;
  title?: string;
  tasks: TaskRow[];
}

export function TaskGroups({ groups, today, showLink = true, showProject = true, projects }: { groups: TaskGroup[]; today: string; showLink?: boolean; showProject?: boolean; /** Projektauswahl beim Ändern; ohne = Feld bleibt weg. */ projects?: readonly ProjectOption[] }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<TaskRow | null>(null);
  /** Zuletzt abgehakt: laesst sich mit „Rückgängig“ zuruecknehmen. */
  const [undo, setUndo] = useState<string | null>(null);
  const dialog = useRef<ConfirmDialogHandle>(null);
  const { run, pending, note } = useAction();

  const complete = (t: TaskRow) =>
    run(
      () => completeTaskAction(t.id),
      (res) => {
        setUndo(res.ok ? t.id : null);
        if (res.ok) return { ok: true, text: `„${t.title}“: ${res.message ?? "Erledigt."}` };
      },
    );

  return (
    <div className="flex flex-col gap-5">
      {note && (
        <div className="flex flex-wrap items-center gap-2" data-testid="task-note">
          <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
            <ActionNote note={note} />
          </div>
          {undo && (
            <Button variant="secondary" className="min-h-11" disabled={pending} onClick={() => run(() => reopenTaskAction(undo), (res) => void (res.ok && setUndo(null)))}>
              Rückgängig
            </Button>
          )}
        </div>
      )}
      {groups
        .filter((g) => g.tasks.length > 0)
        .map((g) => (
          <section key={g.key} aria-label={g.title ?? "Offene Aufgaben"}>
            {g.title && (
              <h2 className={`mb-1 text-sm font-semibold ${g.key === "OVERDUE" ? "text-stamp" : "text-ink"}`}>
                {g.title} <span className="font-normal text-ink-muted">{g.tasks.length}</span>
              </h2>
            )}
            <ul className="divide-y divide-rule text-sm">
              {g.tasks.map((t) =>
                editing === t.id ? (
                  <li key={t.id} className="my-2 rounded-[var(--radius-card)] bg-well p-3">
                    <TaskForm task={t} projects={projects} onDone={() => setEditing(null)} />
                  </li>
                ) : (
                  <li key={t.id} className="flex items-start gap-1 py-1">
                    <label className="-ml-3 flex size-11 shrink-0 cursor-pointer items-center justify-center">
                      <input type="checkbox" className="size-5" checked={false} disabled={pending} onChange={() => complete(t)} aria-label={`„${t.title}“ erledigt`} />
                    </label>
                    <div className="min-w-0 flex-1 py-2.5">
                      <p className="font-medium text-ink [overflow-wrap:anywhere]">{t.title}</p>
                      <p className="flex flex-wrap gap-x-2 text-ink-soft [overflow-wrap:anywhere]">
                        {t.dueOn && <span className={t.dueOn < today ? "font-medium text-stamp" : ""}>{dueLabel(t.dueOn, today)}</span>}
                        {t.repeat && <span className="text-ink-muted">{REPEAT_LABEL[t.repeat]}</span>}
                        {showLink && t.link && (
                          <AllowedLink href={t.link.href} className="text-pen hover:underline">
                            {t.link.label}
                          </AllowedLink>
                        )}
                        {showProject && t.project && (
                          <Link href={`/projekte/${t.project.id}`} className="text-pen hover:underline">
                            {t.project.label}
                          </Link>
                        )}
                      </p>
                      {t.note && <p className="mt-1 whitespace-pre-line text-ink-soft [overflow-wrap:anywhere]">{t.note}</p>}
                      <div className="-ml-2.5 flex gap-1">
                        <Button variant="quiet" size="sm" className="min-h-9" onClick={() => setEditing(t.id)}>
                          Ändern
                        </Button>
                        <Button
                          variant="danger-quiet"
                          size="sm"
                          className="min-h-9"
                          onClick={() => {
                            setToDelete(t);
                            dialog.current?.open();
                          }}
                        >
                          Löschen
                        </Button>
                      </div>
                    </div>
                  </li>
                ),
              )}
            </ul>
          </section>
        ))}
      <ConfirmDialog
        ref={dialog}
        message={toDelete ? `„${toDelete.title}“ löschen?${toDelete.repeat ? " Sie kommt dann auch nicht wieder." : ""}` : ""}
        confirmLabel="Löschen"
        tone="danger"
        onConfirm={() => {
          if (toDelete) run(() => deleteTaskAction(toDelete.id), () => setUndo(null));
        }}
      />
    </div>
  );
}
