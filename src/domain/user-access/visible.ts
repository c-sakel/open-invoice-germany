/** Datenbankfilter fuer gemeinsame Listen: nur Zeilen aus Bereichen, die das Konto ansehen darf. Ohne Einschraenkung leer. */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { NOTIFICATION_SCOPE, TASK_LINK_SCOPE } from "@/lib/auth/entity-areas";
import type { PageRights } from "@/lib/auth/viewer-access";
import { LINK_COLUMN } from "@/domain/task/tasks";
import { TASK_LINK_TYPES, type TaskLinkType } from "@/schemas/task";

/** Aufgaben ohne Bezug sieht jeder; Aufgaben zu Kunde, Rechnung oder Beleg nur, wer den Bereich ansehen darf. */
export function taskWhere(may: PageRights): Prisma.UserTaskWhereInput {
  const blocked = TASK_LINK_TYPES.filter((t) => !may.read(...TASK_LINK_SCOPE[t]));
  return blocked.length === 0 ? {} : { AND: blocked.map((t) => ({ [LINK_COLUMN[t]]: null })) };
}

export async function notificationWhere(orgId: string, may: PageRights): Promise<Prisma.NotificationWhereInput> {
  const hidden = Object.entries(NOTIFICATION_SCOPE).filter(([, scope]) => !may.read(...scope));
  const blocked = TASK_LINK_TYPES.filter((t) => !may.read(...TASK_LINK_SCOPE[t]));
  if (hidden.length === 0 && blocked.length === 0) return {};
  const tasks = blocked.length === 0 ? [] : await dbInternal.userTask.findMany({ where: { orgId, OR: blocked.map((t) => ({ [LINK_COLUMN[t]]: { not: null } })) }, select: { id: true } });
  return {
    // Positivliste: eine Art, die hier niemand eingeordnet hat, bleibt verborgen.
    type: { in: Object.entries(NOTIFICATION_SCOPE).filter(([, scope]) => may.read(...scope)).map(([type]) => type) },
    ...(tasks.length > 0 ? { NOT: { type: "TASK_DUE", entityId: { in: tasks.map((t) => t.id) } } } : {}),
  };
}

/** Bereich der vorhandenen Aufgabe (fuer Abhaken, Aendern, Loeschen); null = ohne Bezug. */
export async function taskLinkType(orgId: string, taskId: string): Promise<TaskLinkType | null> {
  const row = await dbInternal.userTask.findFirst({ where: { orgId, id: taskId }, select: { customerId: true, invoiceId: true, quoteId: true, incomingInvoiceId: true } });
  return row === null ? null : (TASK_LINK_TYPES.find((t) => (row as Record<string, string | null>)[LINK_COLUMN[t]] != null) ?? null);
}
