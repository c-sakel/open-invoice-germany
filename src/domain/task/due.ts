/** Reine Regeln zur Faelligkeit eigener Aufgaben (auch im Browser nutzbar). */
import { addIsoMonths, anchorDayOf, formatIsoDayDe } from "@/lib/iso-day";
import type { TaskRepeat } from "@/schemas/task";

export type TaskDue = "OVERDUE" | "TODAY" | "LATER" | "NONE";

export function taskDue(dueOn: string | null, today: string): TaskDue {
  if (dueOn === null) return "NONE";
  return dueOn < today ? "OVERDUE" : dueOn === today ? "TODAY" : "LATER";
}

const STEP_MONTHS: Readonly<Record<TaskRepeat, number>> = { MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 };
export const REPEAT_LABEL: Readonly<Record<TaskRepeat, string>> = { MONTHLY: "Jeden Monat", QUARTERLY: "Jedes Vierteljahr", YEARLY: "Jedes Jahr" };

/** Naechster Termin der Reihe. Gerechnet ab dem alten Termin, nicht ab dem Erledigen: kein Termin faellt aus. `repeatDay` haelt den Tag (31. -> 28.02. -> 31.03.). */
export const nextDue = (dueOn: string, repeat: TaskRepeat, repeatDay: number | null): string => addIsoMonths(dueOn, STEP_MONTHS[repeat], repeatDay ?? anchorDayOf(dueOn));

/** "Heute", "Morgen" sonst das Datum. */
export function dueLabel(dueOn: string, today: string): string {
  if (dueOn === today) return "Heute";
  const tomorrow = new Date(Date.parse(`${today}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
  return dueOn === tomorrow ? "Morgen" : formatIsoDayDe(dueOn);
}
