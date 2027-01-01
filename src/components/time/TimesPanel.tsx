"use client";

/** Oberster Bereich: Formular, sonst Uhr. `onDemand` (Projektseite): erst auf Knopfdruck, eine laufende Uhr immer. */
import { useMayEdit } from "@/components/auth/RoleProvider";
import { ActionNote } from "@/components/ui/ActionNote";
import { TimeForm } from "./TimeForm";
import { TimerCard, type TimerView } from "./TimerCard";
import { useTimes } from "./TimesProvider";

export function TimesPanel({ timer, onDemand = false }: { timer: TimerView | null; onDemand?: boolean }) {
  const { draft, note, panelRef, clock } = useTimes();
  const mayEdit = useMayEdit();
  const card = mayEdit && (draft ? <TimeForm key={draft.key} initial={draft.value} /> : !onDemand || clock || timer ? <TimerCard timer={timer} /> : null);
  return (
    <div ref={panelRef} className="scroll-mt-20 space-y-3 empty:hidden">
      {card}
      {note && <ActionNote note={note} />}
    </div>
  );
}
