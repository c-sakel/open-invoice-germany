"use client";

/** Kopf der Projektseite: Uhr starten und Zeit eintragen; unten Status ändern. Nur innerhalb von `TimesProvider`. */
import Link from "next/link";
import { setProjectStatusAction } from "@/app/actions/projects";
import { useMayEdit } from "@/components/auth/RoleProvider";
import { useTimes } from "@/components/time/TimesProvider";
import { Button, buttonClass } from "@/components/ui/Button";
import type { ProjectStatus } from "@/schemas/project";

export function ProjectActions({ projectId, status, timerRuns }: { projectId: string; status: ProjectStatus; /** Es läuft schon eine Uhr, egal wofür. */ timerRuns: boolean }) {
  const { open, setClock, run, pending } = useTimes();
  const mayEdit = useMayEdit();
  if (!mayEdit) return null;
  const edit = (
    <Link href={`/projekte/${projectId}/bearbeiten`} className={buttonClass("quiet")}>
      Bearbeiten
    </Link>
  );
  if (status === "DONE") {
    return (
      <>
        {edit}
        <Button variant="secondary" disabled={pending} onClick={() => run(() => setProjectStatusAction(projectId, "ACTIVE"))}>
          Wieder öffnen
        </Button>
      </>
    );
  }
  return (
    <>
      {edit}
      <Button variant={timerRuns ? "primary" : "secondary"} onClick={() => open()}>
        Zeit eintragen
      </Button>
      {!timerRuns && (
        <Button variant="primary" onClick={() => setClock(true)}>
          Uhr starten
        </Button>
      )}
    </>
  );
}

export function ProjectStatusButtons({ projectId, status, openTimes }: { projectId: string; status: ProjectStatus; /** Zeiten, die noch auf keiner Rechnung stehen. */ openTimes: number }) {
  const { run, pending, ask } = useTimes();
  const mayEdit = useMayEdit();
  if (!mayEdit || status === "DONE") return null;
  const set = (next: ProjectStatus) => run(() => setProjectStatusAction(projectId, next));
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="quiet" disabled={pending} onClick={() => set(status === "PAUSED" ? "ACTIVE" : "PAUSED")}>
        {status === "PAUSED" ? "Weitermachen" : "Projekt pausieren"}
      </Button>
      <Button
        variant="secondary"
        disabled={pending}
        onClick={() => (openTimes > 0 ? ask(`${openTimes === 1 ? "1 Zeit ist" : `${openTimes} Zeiten sind`} noch nicht abgerechnet. Trotzdem abschließen?`, "Abschließen", () => set("DONE")) : set("DONE"))}
      >
        Projekt abschließen
      </Button>
    </div>
  );
}
