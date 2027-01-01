"use client";

/** Wofür ist die Zeit: Projekt (wenn es welche gibt) und Kunde. Hat das Projekt einen Kunden, steht er fest. */
import { useId, useState } from "react";
import { ProjectSelect } from "@/components/project/ProjectSelect";
import { CustomerSelect, fieldCls } from "@/components/travel/fields";
import { selectableProjects } from "@/domain/project/label";
import { useTimes } from "./TimesProvider";

export function TargetFields({ projectId, customerId, onChange, locked = false }: { projectId: string; customerId: string | null; onChange: (v: { projectId: string; customerId: string | null }) => void; /** Projekt steht fest (Projektseite). */ locked?: boolean }) {
  const { projects } = useTimes();
  const id = useId();
  // Ein schon gewähltes pausiertes oder abgeschlossenes Projekt bleibt wählbar.
  const [initial] = useState(projectId);
  const choices = selectableProjects(projects, initial || null);
  const project = projects.find((p) => p.id === projectId);
  return (
    <>
      {choices.length > 0 && !locked && (
        <div className="flex min-w-0 flex-col gap-1 text-sm">
          <label htmlFor={id} className="font-medium text-ink-soft">
            Projekt
          </label>
          <ProjectSelect
            id={id}
            value={projectId}
            options={choices}
            emptyLabel="Ohne Projekt"
            onChange={(next) => {
              const p = projects.find((o) => o.id === next);
              // Der Kunde kam vom alten Projekt: beim Wechsel nicht stehen lassen.
              onChange({ projectId: next, customerId: p?.customerId ?? (project?.customerId ? null : customerId) });
            }}
          />
        </div>
      )}
      {project?.customerId ? (
        locked ? null : (
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Kunde</span>
            <span className={`${fieldCls} flex items-center truncate text-ink-soft`}>{project.customerName}</span>
          </div>
        )
      ) : (
        <CustomerSelect value={customerId} onChange={(next) => onChange({ projectId, customerId: next })} />
      )}
    </>
  );
}
