/** Serialisierer fuer `/api/v1/Task` (eigene Aufgaben, `src/domain/task/tasks.ts`; nicht die Buchungsaufgaben `PostingTask`). */
import "../openapi-zod-init"; // muss vor jedem z.object()-Aufruf hier stehen
import { z } from "zod";
import type { TaskRow } from "@/domain/task/tasks";
import { TASK_LINK_TYPES, TASK_REPEATS } from "@/schemas/task";
import { iso } from "./common";

export function serializeTask(t: TaskRow) {
  return {
    objectName: "Task" as const,
    id: t.id,
    title: t.title,
    note: t.note,
    dueOn: t.dueOn,
    repeat: t.repeat,
    linkType: t.link?.type ?? null,
    linkId: t.link?.id ?? null,
    linkLabel: t.link?.label ?? null,
    projectId: t.project?.id ?? null,
    done: t.doneAt !== null,
    doneAt: iso(t.doneAt),
    doneBy: t.doneBy,
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.updatedAt),
  };
}

export const taskSchema = z.object({
  objectName: z.literal("Task"),
  id: z.string(),
  title: z.string(),
  note: z.string().nullable(),
  dueOn: z.string().nullable(),
  repeat: z.enum(TASK_REPEATS).nullable(),
  linkType: z.enum(TASK_LINK_TYPES).nullable(),
  linkId: z.string().nullable(),
  linkLabel: z.string().nullable(),
  projectId: z.string().nullable().describe("Projekt; Ids unter /api/v1/Project"),
  done: z.boolean(),
  doneAt: z.string().nullable(),
  doneBy: z.string().nullable(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
