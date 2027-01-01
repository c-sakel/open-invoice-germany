"use client";

/** Offene Aufgaben auf einer Detailseite (Kunde, Rechnung, Dokument, Beleg, Projekt) mit „Aufgabe anlegen“. */
import { useMayEdit } from "@/components/auth/RoleProvider";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type { TaskLink, TaskRow } from "@/domain/task/tasks";
import { TaskForm } from "./TaskForm";
import { TaskGroups } from "./TaskGroups";

export function TasksCard({ link, projectId, tasks, today }: { link?: TaskLink; /** Karte auf der Projektseite. */ projectId?: string; tasks: TaskRow[]; today: string }) {
  const mayEdit = useMayEdit();
  const [adding, setAdding] = useState(false);
  if (!mayEdit) return null;
  return (
    <div id="aufgaben" className="scroll-mt-20">
      <Card
        title="Aufgaben"
        action={
          adding ? undefined : (
            <Button variant="secondary" size="sm" className="min-h-9" onClick={() => setAdding(true)}>
              Aufgabe anlegen
            </Button>
          )
        }
      >
        {adding && (
          <div className="mb-3 rounded-[var(--radius-card)] bg-well p-3">
            <TaskForm link={link} projectId={projectId} onDone={() => setAdding(false)} />
          </div>
        )}
        {tasks.length === 0 && !adding && <p className="text-sm text-ink-muted">Nichts offen.</p>}
        <TaskGroups groups={[{ key: "OPEN", tasks }]} today={today} showLink={link === undefined} showProject={projectId === undefined} />
      </Card>
    </div>
  );
}
