"use client";

/** Oberster Bereich: laufende Uhr immer, die Formulare erst auf Knopfdruck (`TimesActions`). */
import { useMayEdit } from "@/components/auth/RoleProvider";
import { ActionNote } from "@/components/ui/ActionNote";
import { TimeForm } from "./TimeForm";
import { TimerCard, type TimerView } from "./TimerCard";
import { useTimes } from "./TimesProvider";

export function TimesPanel({ timer }: { timer: TimerView | null }) {
  const { draft, note, panelRef, clock } = useTimes();
  const mayEdit = useMayEdit();
  const card = mayEdit && (draft ? <TimeForm key={draft.key} initial={draft.value} /> : clock || timer ? <TimerCard timer={timer} /> : null);
  return (
    <div ref={panelRef} className="scroll-mt-20 space-y-3 empty:hidden">
      {card}
      {note && <ActionNote note={note} />}
    </div>
  );
}
