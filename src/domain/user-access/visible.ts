/** Datenbankfilter fuer gemeinsame Listen: nur Zeilen aus Bereichen, die das Konto ansehen darf. Ohne Einschraenkung leer. */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import type { Scope } from "@/lib/auth/areas";
import { NOTIFICATION_SCOPE, TASK_LINK_SCOPE, TASK_PROJECT_SCOPE } from "@/lib/auth/entity-areas";
import type { PageRights } from "@/lib/auth/viewer-access";
import { LINK_COLUMN } from "@/domain/task/tasks";
import { TASK_LINK_TYPES } from "@/schemas/task";

/** Woran eine Aufgabe haengen kann, mit dem Bereich dazu. Ein Projekt geht zusaetzlich zu einer Verknuepfung: dann gelten beide. */
const TASK_COLUMNS = [...TASK_LINK_TYPES.map((t) => ({ column: LINK_COLUMN[t], scope: TASK_LINK_SCOPE[t] })), { column: "projectId" as const, scope: TASK_PROJECT_SCOPE }];
const blockedColumns = (may: PageRights) => TASK_COLUMNS.filter((c) => !may.read(...c.scope)).map((c) => c.column);

/** Aufgaben ohne Bezug sieht jeder; Aufgaben zu Kunde, Rechnung, Beleg oder Projekt nur, wer den Bereich ansehen darf. */
export function taskWhere(may: PageRights): Prisma.UserTaskWhereInput {
  if (!may.internal) return { id: { in: [] } };
  const blocked = blockedColumns(may);
  return blocked.length === 0 ? {} : { AND: blocked.map((c) => ({ [c]: null })) };
}

export async function notificationWhere(orgId: string, may: PageRights): Promise<Prisma.NotificationWhereInput> {
  const hidden = Object.entries(NOTIFICATION_SCOPE).filter(([, scope]) => !may.read(...scope));
  const blocked = blockedColumns(may);
  if (hidden.length === 0 && blocked.length === 0) return {};
  const tasks = blocked.length === 0 ? [] : await dbInternal.userTask.findMany({ where: { orgId, OR: blocked.map((c) => ({ [c]: { not: null } })) }, select: { id: true } });
  return {
    // Positivliste: eine Art, die hier niemand eingeordnet hat, bleibt verborgen.
    type: { in: Object.entries(NOTIFICATION_SCOPE).filter(([, scope]) => may.read(...scope)).map(([type]) => type) },
    ...(tasks.length > 0 ? { NOT: { type: "TASK_DUE", entityId: { in: tasks.map((t) => t.id) } } } : {}),
  };
}

/** Bereiche der vorhandenen Aufgabe (fuer Abhaken, Aendern, Loeschen); leer = ohne Bezug. */
export async function taskScope(orgId: string, taskId: string): Promise<Scope> {
  const row = await dbInternal.userTask.findFirst({ where: { orgId, id: taskId }, select: { customerId: true, invoiceId: true, quoteId: true, incomingInvoiceId: true, projectId: true } });
  return row === null ? [] : TASK_COLUMNS.filter((c) => row[c.column] !== null).flatMap((c) => c.scope);
}
