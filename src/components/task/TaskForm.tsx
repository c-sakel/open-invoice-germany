"use client";

/** Aufgabe anlegen oder aendern: Titel und Datum sofort, Notiz und Wiederholung auf Wunsch. */
import { useState, type FormEvent } from "react";
import { saveTaskAction } from "@/app/actions/task";
import { fieldCls, Labeled } from "@/components/travel/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";
import { ProjectSelect } from "@/components/project/ProjectSelect";
import { selectableProjects, type ProjectOption } from "@/domain/project/label";
import { REPEAT_LABEL } from "@/domain/task/due";
import type { TaskLink, TaskRow } from "@/domain/task/tasks";
import { TASK_REPEATS, type TaskRepeat } from "@/schemas/task";

const blank = { title: "", dueOn: "", note: "", repeat: "" as TaskRepeat | "", projectId: "" };

export function TaskForm({ task, link, projects = [], projectId, onDone }: { task?: TaskRow; link?: TaskLink; /** Auswahl; leer = kein Feld. */ projects?: readonly ProjectOption[]; /** Neue Aufgabe gehört fest zu diesem Projekt. */ projectId?: string; /** Nach dem Speichern und bei „Abbrechen“; ohne steht das Formular immer da. */ onDone?: () => void }) {
  const [v, setV] = useState(task ? { title: task.title, dueOn: task.dueOn ?? "", note: task.note ?? "", repeat: task.repeat ?? ("" as const), projectId: task.project?.id ?? "" } : blank);
  const [more, setMore] = useState(Boolean(task?.note || task?.repeat || (task?.project && projects.length > 0)));
  const { run, pending, note } = useAction();
  const choices = selectableProjects(projects, task?.project?.id ?? null);
  const set = (patch: Partial<typeof blank>) => setV((old) => ({ ...old, ...patch }));

  function submit(e: FormEvent) {
    e.preventDefault();
    run(
      () => saveTaskAction({ title: v.title, dueOn: v.dueOn || null, note: v.note || null, repeat: v.repeat || null, ...(projectId !== undefined ? { projectId } : choices.length > 0 ? { projectId: v.projectId || null } : {}), ...(link ? { linkType: link.type, linkId: link.id } : {}) }, task?.id),
      (res) => {
        if (!res.ok) return;
        if (onDone) return onDone();
        setV(blank);
        setMore(false);
      },
    );
  }

  return (
    <form onSubmit={submit} className="space-y-3" aria-label={task ? "Aufgabe ändern" : "Aufgabe anlegen"}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <Labeled label="Was ist zu tun?" className="sm:flex-1">
          <input required maxLength={200} autoFocus={onDone !== undefined} autoComplete="off" className={fieldCls} value={v.title} onChange={(e) => set({ title: e.target.value })} />
        </Labeled>
        <Labeled label={v.repeat === "" ? "Bis wann? (freiwillig)" : "Bis wann?"} className="sm:w-48">
          <input type="date" required={v.repeat !== ""} className={fieldCls} value={v.dueOn} onChange={(e) => set({ dueOn: e.target.value })} />
        </Labeled>
      </div>
      {more && (
        <>
          <Labeled label="Notiz">
            <textarea rows={3} maxLength={2000} className={fieldCls} value={v.note} onChange={(e) => set({ note: e.target.value })} />
          </Labeled>
          {choices.length > 0 && (
            <Labeled label="Projekt" className="sm:max-w-sm">
              <ProjectSelect value={v.projectId} onChange={(id) => set({ projectId: id })} options={choices} />
            </Labeled>
          )}
          <Labeled label="Wiederholen" className="sm:w-60">
            <select className={fieldCls} value={v.repeat} onChange={(e) => set({ repeat: TASK_REPEATS.find((r) => r === e.target.value) ?? "" })}>
              <option value="">Nein, nur einmal</option>
              {TASK_REPEATS.map((r) => (
                <option key={r} value={r}>
                  {REPEAT_LABEL[r]}
                </option>
              ))}
            </select>
          </Labeled>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" className="min-h-11" disabled={pending}>
          {pending ? "Speichert…" : task ? "Speichern" : "Anlegen"}
        </Button>
        {!more && (
          <Button variant="quiet" className="min-h-11" onClick={() => setMore(true)}>
            {choices.length > 0 ? "Notiz, Projekt, Wiederholung" : "Notiz, Wiederholung"}
          </Button>
        )}
        {onDone && (
          <Button variant="quiet" className="min-h-11" onClick={onDone}>
            Abbrechen
          </Button>
        )}
      </div>
      <ActionNote note={note} />
    </form>
  );
}
