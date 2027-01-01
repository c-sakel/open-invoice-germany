/**
 * Eigene Aufgaben ("Meine Aufgaben"): frei aenderbar und loeschbar, kein Buchungsbeleg (nicht zu verwechseln mit `PostingTask`,
 * den Buchungsaufgaben der Buchhaltung). Hoechstens eine Verknuepfung: Kunde, Rechnung, Angebot/Dokument oder Eingangsbeleg.
 * Wiederholung: beim Erledigen entsteht genau eine naechste Aufgabe (`previousId` eindeutig); "Rueckgaengig" nimmt sie zurueck,
 * solange niemand sie angefasst hat.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { anchorDayOf } from "@/lib/iso-day";
import { NotFoundError } from "@/domain/errors";
import { effectiveHeader, INCOMING_DOC_SELECT } from "@/domain/accounting/incoming/read";
import { projectLabel } from "@/domain/project/label";
import { assertProjectAssignable } from "@/domain/project/manage";
import { createNotification } from "@/domain/notifications/create";
import { parsePatch } from "@/schemas/partial-input";
import { TASK_REPEATS, taskInputSchema, taskListFilterSchema, type TaskLinkType, type TaskRepeat } from "@/schemas/task";
import { nextDue, taskDue, type TaskDue } from "./due";

const NOT_FOUND = "Aufgabe nicht gefunden.";
export const TASK_ENTITY = "TASK";

export interface TaskLink {
  type: TaskLinkType;
  id: string;
}

export interface TaskRow {
  id: string;
  title: string;
  note: string | null;
  /** Berliner Tag (JJJJ-MM-TT). */
  dueOn: string | null;
  repeat: TaskRepeat | null;
  doneAt: Date | null;
  doneBy: string | null;
  link: (TaskLink & { label: string; href: string }) | null;
  project: { id: string; label: string } | null;
  createdAt: Date;
  updatedAt: Date;
}
export type OpenTask = TaskRow & { due: TaskDue };

const INCLUDE = {
  customer: { select: { name: true } },
  invoice: { select: { number: true, type: true } },
  quote: { select: { number: true, kind: true } },
  incomingInvoice: { select: INCOMING_DOC_SELECT },
  project: { select: { id: true, number: true, name: true } },
} as const satisfies Prisma.UserTaskInclude;
type DbTask = Prisma.UserTaskGetPayload<{ include: typeof INCLUDE }>;

const QUOTE_LABEL: Record<string, string> = { ANGEBOT: "Angebot", AUFTRAGSBESTAETIGUNG: "Auftragsbestätigung", PROFORMA: "Proforma" };

function linkOf(t: DbTask): TaskRow["link"] {
  if (t.customerId && t.customer) return { type: "CUSTOMER", id: t.customerId, label: t.customer.name, href: `/kunden/${t.customerId}` };
  if (t.invoiceId && t.invoice) {
    const kind = t.invoice.type === "CREDIT_NOTE" ? "Gutschrift" : "Rechnung";
    return { type: "INVOICE", id: t.invoiceId, label: t.invoice.number ? `${kind} ${t.invoice.number}` : `${kind} (Entwurf)`, href: `/rechnungen/${t.invoiceId}` };
  }
  if (t.quoteId && t.quote) return { type: "QUOTE", id: t.quoteId, label: `${QUOTE_LABEL[t.quote.kind] ?? "Dokument"} ${t.quote.number ?? "(Entwurf)"}`, href: `/dokumente/${t.quoteId}` };
  if (t.incomingInvoiceId && t.incomingInvoice) {
    const h = effectiveHeader(t.incomingInvoice);
    return { type: "RECEIPT", id: t.incomingInvoiceId, label: h.supplierName ? `Beleg von ${h.supplierName}` : `Beleg ${h.number ?? ""}`.trim(), href: `/eingang/${t.incomingInvoiceId}` };
  }
  return null;
}

const repeatOf = (v: string | null): TaskRepeat | null => TASK_REPEATS.find((r) => r === v) ?? null;

function toRow(t: DbTask): TaskRow {
  return { id: t.id, title: t.title, note: t.note, dueOn: t.dueOn, repeat: repeatOf(t.repeat), doneAt: t.doneAt, doneBy: t.doneBy, link: linkOf(t), project: t.project && { id: t.project.id, label: projectLabel(t.project) }, createdAt: t.createdAt, updatedAt: t.updatedAt };
}

export const LINK_COLUMN = { CUSTOMER: "customerId", INVOICE: "invoiceId", QUOTE: "quoteId", RECEIPT: "incomingInvoiceId" } as const satisfies Record<TaskLinkType, keyof Prisma.UserTaskWhereInput>;

const linkColumns = (link: TaskLink | null) => ({ customerId: null, invoiceId: null, quoteId: null, incomingInvoiceId: null, ...(link ? { [LINK_COLUMN[link.type]]: link.id } : {}) });
const linkWhere = (link: TaskLink): Prisma.UserTaskWhereInput => ({ [LINK_COLUMN[link.type]]: link.id });

/** Das Ziel muss derselben Firma gehoeren. */
async function assertLink(orgId: string, { type, id }: TaskLink): Promise<void> {
  const args = { where: { id, orgId }, select: { id: true } } as const;
  const hit =
    type === "CUSTOMER"
      ? await dbInternal.customer.findFirst(args)
      : type === "INVOICE"
        ? await dbInternal.invoice.findFirst(args)
        : type === "QUOTE"
          ? await dbInternal.quote.findFirst(args)
          : await dbInternal.incomingInvoice.findFirst(args);
  if (!hit) throw new NotFoundError("Der verknüpfte Eintrag wurde nicht gefunden.");
}

export async function getTask(orgId: string, id: string): Promise<TaskRow> {
  const row = await dbInternal.userTask.findFirst({ where: { id, orgId }, include: INCLUDE });
  if (!row) throw new NotFoundError(NOT_FOUND);
  return toRow(row);
}

/** Anlegen (ohne `id`) oder aendern; beim Aendern bleibt Weggelassenes unveraendert, null leert ein Feld. */
export async function saveTask(orgId: string, raw: unknown, actor: string, id?: string): Promise<TaskRow> {
  const old = id === undefined ? null : await dbInternal.userTask.findFirst({ where: { id, orgId }, include: INCLUDE });
  if (id !== undefined && old === null) throw new NotFoundError(NOT_FOUND);
  const oldLink = old && linkOf(old);
  const stored = old && { title: old.title, note: old.note, dueOn: old.dueOn, repeat: old.repeat, linkType: oldLink?.type ?? null, linkId: oldLink?.id ?? null, projectId: old.projectId };
  const v = parsePatch(taskInputSchema, stored, raw);
  const link = v.linkType !== null && v.linkId !== null ? { type: v.linkType, id: v.linkId } : null;
  if (link && (link.type !== oldLink?.type || link.id !== oldLink.id)) await assertLink(orgId, link);
  if (v.projectId !== null && v.projectId !== old?.projectId) await assertProjectAssignable(dbInternal, orgId, v.projectId);
  const sameSeries = old !== null && old.repeatDay !== null && old.dueOn === v.dueOn;
  const data = {
    title: v.title,
    note: v.note === "" ? null : v.note,
    dueOn: v.dueOn,
    repeat: v.repeat,
    repeatDay: v.repeat === null || v.dueOn === null ? null : sameSeries ? old.repeatDay : anchorDayOf(v.dueOn),
    ...linkColumns(link),
    projectId: v.projectId,
  };
  if (old === null) return toRow(await dbInternal.userTask.create({ data: { ...data, orgId, createdBy: actor }, include: INCLUDE }));
  const res = await dbInternal.userTask.updateMany({ where: { id: old.id, orgId }, data });
  if (res.count !== 1) throw new NotFoundError(NOT_FOUND);
  // Neuer Termin: die Meldung zum alten Termin ist hinfaellig.
  if (old.dueOn !== v.dueOn) await dbInternal.notification.deleteMany({ where: { orgId, entityType: TASK_ENTITY, entityId: old.id, readAt: null } });
  return getTask(orgId, old.id);
}

/** Loescht die Aufgabe samt ihren Meldungen (dort steht der Titel). Bei einer Wiederholung endet die Reihe. */
export async function deleteTask(orgId: string, id: string): Promise<void> {
  await dbInternal.$transaction(async (tx) => {
    const res = await tx.userTask.deleteMany({ where: { id, orgId } });
    if (res.count !== 1) throw new NotFoundError(NOT_FOUND);
    await tx.notification.deleteMany({ where: { orgId, entityType: TASK_ENTITY, entityId: id } });
  });
}

/** Erledigen. Schon erledigt = nichts zu tun. `nextDueOn`: Termin der neu entstandenen naechsten Aufgabe. */
export async function completeTask(orgId: string, id: string, actor: string, now: Date = new Date()): Promise<{ nextDueOn: string | null }> {
  return dbInternal.$transaction(async (tx) => {
    const claimed = await tx.userTask.updateMany({ where: { id, orgId, doneAt: null }, data: { doneAt: now, doneBy: actor } });
    const task = await tx.userTask.findFirst({ where: { id, orgId } });
    if (!task) throw new NotFoundError(NOT_FOUND);
    if (claimed.count !== 1) return { nextDueOn: null };
    await tx.notification.updateMany({ where: { orgId, entityType: TASK_ENTITY, entityId: id, readAt: null }, data: { readAt: now } });
    const repeat = repeatOf(task.repeat);
    if (repeat === null || task.dueOn === null) return { nextDueOn: null };
    if (await tx.userTask.findUnique({ where: { previousId: id }, select: { id: true } })) return { nextDueOn: null };
    const dueOn = nextDue(task.dueOn, repeat, task.repeatDay);
    await tx.userTask.create({
      data: {
        orgId, title: task.title, note: task.note, dueOn, repeat, repeatDay: task.repeatDay, previousId: id, createdBy: task.createdBy,
        customerId: task.customerId, invoiceId: task.invoiceId, quoteId: task.quoteId, incomingInvoiceId: task.incomingInvoiceId, projectId: task.projectId,
      },
      select: { id: true },
    });
    return { nextDueOn: dueOn };
  });
}

/** Wieder oeffnen. Die beim Erledigen entstandene naechste Aufgabe verschwindet, wenn sie noch offen und unveraendert ist. */
export async function reopenTask(orgId: string, id: string): Promise<void> {
  await dbInternal.$transaction(async (tx) => {
    const reopened = await tx.userTask.updateMany({ where: { id, orgId, doneAt: { not: null } }, data: { doneAt: null, doneBy: null } });
    const task = await tx.userTask.findFirst({ where: { id, orgId } });
    if (!task) throw new NotFoundError(NOT_FOUND);
    const repeat = repeatOf(task.repeat);
    if (reopened.count !== 1 || repeat === null || task.dueOn === null) return;
    const next = await tx.userTask.findFirst({
      where: {
        orgId, previousId: id, doneAt: null, title: task.title, note: task.note, repeat, dueOn: nextDue(task.dueOn, repeat, task.repeatDay),
        customerId: task.customerId, invoiceId: task.invoiceId, quoteId: task.quoteId, incomingInvoiceId: task.incomingInvoiceId, projectId: task.projectId,
      },
      select: { id: true },
    });
    if (!next) return;
    await tx.userTask.deleteMany({ where: { id: next.id, orgId } });
    await tx.notification.deleteMany({ where: { orgId, entityType: TASK_ENTITY, entityId: next.id } });
  });
}

/* ---------- Listen ---------- */

const OPEN_ORDER = [{ dueOn: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { id: "asc" }] satisfies Prisma.UserTaskOrderByWithRelationInput[];
const DONE_ORDER = [{ doneAt: "desc" }, { id: "asc" }] satisfies Prisma.UserTaskOrderByWithRelationInput[];

/** Offene Aufgaben der Firma, dringendste zuerst (ueberfaellig, heute, spaeter, ohne Datum). Auch fuer die Startseite. */
export async function openTasks(orgId: string, now: Date = new Date(), limit = 500, visible: Prisma.UserTaskWhereInput = {}): Promise<OpenTask[]> {
  const today = berlinDateKey(now);
  const rows = await dbInternal.userTask.findMany({ where: { AND: [{ orgId, doneAt: null }, visible] }, orderBy: OPEN_ORDER, take: limit, include: INCLUDE });
  return rows.map((r) => ({ ...toRow(r), due: taskDue(r.dueOn, today) }));
}

/** Offene Aufgaben zu einem Kunden, einer Rechnung, einem Dokument oder Beleg. */
export async function openTasksFor(orgId: string, link: TaskLink, visible: Prisma.UserTaskWhereInput = {}): Promise<TaskRow[]> {
  return (await dbInternal.userTask.findMany({ where: { AND: [{ orgId, doneAt: null, ...linkWhere(link) }, visible] }, orderBy: OPEN_ORDER, include: INCLUDE })).map(toRow);
}

/** Aufgaben eines Projekts: offene zuerst, darunter die zuletzt erledigten. */
export async function tasksOfProject(orgId: string, projectId: string, now: Date = new Date(), visible: Prisma.UserTaskWhereInput = {}): Promise<{ open: OpenTask[]; done: TaskRow[] }> {
  const today = berlinDateKey(now);
  const [open, done] = await Promise.all([
    dbInternal.userTask.findMany({ where: { ...visible, orgId, projectId, doneAt: null }, orderBy: OPEN_ORDER, include: INCLUDE }),
    dbInternal.userTask.findMany({ where: { ...visible, orgId, projectId, doneAt: { not: null } }, orderBy: DONE_ORDER, take: 20, include: INCLUDE }),
  ]);
  return { open: open.map((r) => ({ ...toRow(r), due: taskDue(r.dueOn, today) })), done: done.map(toRow) };
}

/** Zuletzt erledigte zuerst; `doneByName` nur, wenn eine Anmeldung sie erledigt hat. */
export async function doneTasks(orgId: string, limit: number, visible: Prisma.UserTaskWhereInput = {}): Promise<(TaskRow & { doneByName: string | null })[]> {
  const rows = await dbInternal.userTask.findMany({ where: { AND: [{ orgId, doneAt: { not: null } }, visible] }, orderBy: DONE_ORDER, take: limit, include: INCLUDE });
  const ids = [...new Set(rows.flatMap((r) => (r.doneBy === null ? [] : [r.doneBy])))];
  const users = ids.length === 0 ? [] : await dbInternal.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } });
  const names = new Map(users.map((u) => [u.id, u.email]));
  return rows.map((r) => ({ ...toRow(r), doneByName: names.get(r.doneBy ?? "") ?? null }));
}

/** Liste der REST-API: offene nach Faelligkeit, erledigte zuletzt erledigte zuerst. */
export async function listTasksApi(orgId: string, raw: unknown): Promise<{ rows: TaskRow[]; total: number; limit: number; offset: number }> {
  const f = taskListFilterSchema.parse(raw);
  const where: Prisma.UserTaskWhereInput = {
    orgId,
    ...(f.status === "all" ? {} : { doneAt: f.status === "open" ? null : { not: null } }),
    ...(f.dueTo ? { dueOn: { lte: f.dueTo } } : {}),
    ...(f.projectId ? { projectId: f.projectId } : {}),
    AND: [
      ...(f.linkType && f.linkId ? [linkWhere({ type: f.linkType, id: f.linkId })] : []),
      ...(f.linkType && !f.linkId ? [{ [LINK_COLUMN[f.linkType]]: { not: null } }] : []),
      ...(f.linkId && !f.linkType ? [{ OR: Object.values(LINK_COLUMN).map((c) => ({ [c]: f.linkId })) }] : []),
    ],
  };
  const [total, rows] = await Promise.all([
    dbInternal.userTask.count({ where }),
    dbInternal.userTask.findMany({ where, orderBy: f.status === "done" ? DONE_ORDER : OPEN_ORDER, skip: f.offset, take: f.limit, include: INCLUDE }),
  ]);
  return { rows: rows.map(toRow), total, limit: f.limit, offset: f.offset };
}

/** Am Faelligkeitstag (oder beim naechsten Lauf danach) eine Meldung je Aufgabe und Termin. */
export async function checkTaskReminders(orgId: string, now: Date): Promise<number> {
  const due = await dbInternal.userTask.findMany({ where: { orgId, doneAt: null, dueOn: { not: null, lte: berlinDateKey(now) } }, select: { id: true, title: true, dueOn: true } });
  let created = 0;
  for (const t of due) {
    const res = await createNotification({ orgId, type: "TASK_DUE", title: `Aufgabe fällig: ${t.title}`, link: "/aufgaben", entityType: TASK_ENTITY, entityId: t.id, dedupeKey: `TASK_DUE:${t.id}:${t.dueOn}`, at: now });
    if (res) created += 1;
  }
  return created;
}
