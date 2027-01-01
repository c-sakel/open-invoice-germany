/**
 * Projekte verwalten: auflisten, anlegen, ändern, löschen. Löschen geht nur unbenutzt; sonst wird das Projekt abgeschlossen
 * und verschwindet aus den Auswahlfeldern. Jede Änderung steht im verketteten Änderungsprotokoll.
 */
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { InvalidOperationError, NotFoundError, ValidationError } from "@/domain/errors";
import { parsePatch } from "@/schemas/partial-input";
import { projectInputSchema, projectListFilterSchema, type ProjectStatus } from "@/schemas/project";
import { projectLabel, type ProjectOption } from "./label";

const ENTITY = "PROJECT";
const NOT_FOUND = "Projekt nicht gefunden.";
type Db = Prisma.TransactionClient;

const SELECT = {
  id: true, number: true, name: true, customerId: true, color: true, status: true, startOn: true, endOn: true, budgetMinutes: true, budgetCents: true,
  rateCents: true, note: true, createdAt: true, updatedAt: true, customer: { select: { name: true } },
} as const satisfies Prisma.ProjectSelect;

export interface ProjectRow {
  id: string;
  number: string | null;
  name: string;
  customerId: string | null;
  customerName: string | null;
  color: string;
  status: ProjectStatus;
  startOn: string | null;
  endOn: string | null;
  budgetMinutes: number | null;
  budgetCents: number | null;
  rateCents: number | null;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const rowOf = ({ customer, ...r }: Prisma.ProjectGetPayload<{ select: typeof SELECT }>): ProjectRow => ({ ...r, status: r.status as ProjectStatus, customerName: customer?.name ?? null });

const collator = new Intl.Collator("de", { numeric: true });
const RANK: Record<string, number> = { ACTIVE: 0, PAUSED: 1, DONE: 2 };
/** Aktive zuerst, dann nach Name. */
const order = (a: { status: string; name: string; id: string }, b: { status: string; name: string; id: string }): number =>
  (RANK[a.status] ?? 3) - (RANK[b.status] ?? 3) || collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1);

export async function listProjects(orgId: string, raw: unknown = {}): Promise<{ rows: ProjectRow[]; total: number; limit: number; offset: number }> {
  const f = projectListFilterSchema.parse(raw);
  const rows = await dbInternal.project.findMany({
    where: { orgId, ...(f.status === "ALL" ? {} : { status: f.status }), ...(f.customerId === undefined ? {} : { customerId: f.customerId }) },
    select: SELECT,
  });
  // Suche im Speicher: SQLite vergleicht Umlaute nicht ohne Großschreibung.
  const words = (f.q ?? "").toLocaleLowerCase("de").split(/\s+/).filter(Boolean);
  const hits = rows.map(rowOf).filter((r) => {
    const text = [r.number, r.name, r.customerName, r.note].filter(Boolean).join(" ").toLocaleLowerCase("de");
    return words.every((w) => text.includes(w));
  });
  return { rows: hits.sort(order).slice(f.offset, f.offset + f.limit), total: hits.length, limit: f.limit, offset: f.offset };
}

export async function getProject(orgId: string, id: string): Promise<ProjectRow> {
  const row = await dbInternal.project.findFirst({ where: { id, orgId }, select: SELECT });
  if (!row) throw new NotFoundError(NOT_FOUND);
  return rowOf(row);
}

/** Anzahl je Status für die Reiter der Übersicht. */
export async function projectCounts(orgId: string): Promise<Record<ProjectStatus, number>> {
  const rows = await dbInternal.project.groupBy({ by: ["status"], where: { orgId }, _count: { _all: true } });
  const of = (s: ProjectStatus): number => rows.find((r) => r.status === s)?._count._all ?? 0;
  return { ACTIVE: of("ACTIVE"), PAUSED: of("PAUSED"), DONE: of("DONE") };
}

async function options(where: Prisma.ProjectWhereInput): Promise<ProjectOption[]> {
  const rows = await dbInternal.project.findMany({ where, select: { id: true, number: true, name: true, color: true, status: true, customerId: true, rateCents: true, customer: { select: { name: true } } } });
  return rows.sort(order).map(({ customer, number, name, ...r }) => ({ ...r, label: projectLabel({ number, name }), customerName: customer?.name ?? null }));
}

/** Auswahl für ein Feld: aktive Projekte, dazu das schon zugeordnete. Leer heißt: kein Feld zeigen. */
export async function projectOptions(orgId: string, currentId: string | null = null): Promise<ProjectOption[]> {
  return options({ orgId, OR: [{ status: "ACTIVE" }, ...(currentId === null ? [] : [{ id: currentId }])] });
}

/** Auswahl für Listenfilter: auch pausierte und abgeschlossene. */
export async function projectFilterOptions(orgId: string): Promise<ProjectOption[]> {
  return options({ orgId });
}

/** Prüft eine neue Zuordnung: eigene Firma und nicht abgeschlossen. */
export async function assertProjectAssignable(db: Db, orgId: string, id: string): Promise<{ customerId: string | null; rateCents: number | null }> {
  const row = await db.project.findFirst({ where: { id, orgId }, select: { status: true, customerId: true, rateCents: true } });
  if (!row) throw new NotFoundError(NOT_FOUND);
  if (row.status === "DONE") throw new InvalidOperationError("Dieses Projekt ist abgeschlossen. Setze es wieder auf „Aktiv“, wenn noch etwas dazukommt.");
  return row;
}

/** Nur übernehmen, was noch benutzbar ist: für Folgebelege und Kopien. */
export async function openProjectId(db: Db, orgId: string, id: string | null): Promise<string | null> {
  if (id === null) return null;
  return (await db.project.findFirst({ where: { id, orgId, status: { not: "DONE" } }, select: { id: true } }))?.id ?? null;
}

const known = (e: unknown, code: string): boolean => e instanceof Prisma.PrismaClientKnownRequestError && e.code === code;

/** Anlegen (ohne `id`) oder ändern; beim Ändern bleibt Weggelassenes unverändert, null leert ein Feld. */
export async function saveProject(orgId: string, raw: unknown, actor: string, id?: string, now: Date = new Date()): Promise<ProjectRow> {
  try {
    return await withChangeLogRetry(() =>
      dbInternal.$transaction(async (tx) => {
        const found = id === undefined ? null : await tx.project.findFirst({ where: { id, orgId }, select: SELECT });
        if (id !== undefined && found === null) throw new NotFoundError(NOT_FOUND);
        const { id: _id, createdAt: _c, updatedAt: _u, customer: _k, ...stored } = found ?? { id: "", createdAt: now, updatedAt: now, customer: null };
        const v = parsePatch(projectInputSchema, found === null ? null : stored, raw);
        if (v.customerId !== null && v.customerId !== found?.customerId && !(await tx.customer.findFirst({ where: { id: v.customerId, orgId }, select: { id: true } }))) throw new NotFoundError("Kunde nicht gefunden.");
        if (v.number !== null) {
          const number = v.number.toLowerCase();
          const others = await tx.project.findMany({ where: { orgId, number: { not: null }, ...(id === undefined ? {} : { id: { not: id } }) }, select: { number: true } });
          if (others.some((o) => o.number?.toLowerCase() === number)) throw new ValidationError("Diese Nummer gibt es schon.");
        }
        if (found === null) {
          const row = await tx.project.create({ data: { ...v, orgId, createdBy: actor }, select: SELECT });
          await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: row.id, action: "CREATE", actor, at: now, diff: { number: v.number, name: v.name } });
          return rowOf(row);
        }
        // Die Zeiten eines Projekts gehören alle demselben Kunden, sonst ließen sie sich nicht zusammen abrechnen.
        if (v.customerId !== null && v.customerId !== found.customerId) {
          const other = { orgId, projectId: found.id, customerId: { not: v.customerId } };
          if ((await tx.timeEntry.count({ where: other })) + (await tx.timeTimer.count({ where: other })) > 0) throw new InvalidOperationError("An diesem Projekt hängen schon Zeiten für einen anderen Kunden. Lege für den neuen Kunden ein eigenes Projekt an.");
        }
        const before = stored as Record<string, unknown>;
        const changed = Object.entries(v).filter(([k, value]) => before[k] !== value);
        if (changed.length === 0) return rowOf(found);
        const row = await tx.project.update({ where: { id: found.id }, data: v, select: SELECT });
        await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: row.id, action: "UPDATE", actor, at: now, diff: { from: Object.fromEntries(changed.map(([k]) => [k, before[k]])), to: Object.fromEntries(changed) } as Prisma.InputJsonObject });
        return rowOf(row);
      }),
    );
  } catch (e) {
    // Zwei gleichzeitige Eingaben: der eindeutige Index entscheidet.
    if (known(e, "P2002")) throw new ValidationError("Diese Nummer gibt es schon.");
    throw e;
  }
}

const USES = { select: { invoices: true, quotes: true, incomingInvoices: true, travelEntries: true, timeEntries: true, timeTimers: true, userTasks: true } } as const;

/** Wie oft ein Projekt benutzt ist; 0 = löschbar. */
export async function projectUseCount(orgId: string, id: string): Promise<number> {
  const row = await dbInternal.project.findFirst({ where: { id, orgId }, select: { _count: USES } });
  return Object.values(row?._count ?? {}).reduce((s, n) => s + n, 0);
}

export async function deleteProject(orgId: string, id: string, actor: string, now: Date = new Date()): Promise<void> {
  const used = (): never => {
    throw new InvalidOperationError("Dieses Projekt wird benutzt. Du kannst es abschließen, dann steht es in keiner Auswahl mehr.");
  };
  try {
    await withChangeLogRetry(() =>
      dbInternal.$transaction(async (tx) => {
        const row = await tx.project.findFirst({ where: { id, orgId }, select: { number: true, name: true, _count: USES } });
        if (!row) throw new NotFoundError(NOT_FOUND);
        if (Object.values(row._count).some((n) => n > 0)) used();
        await tx.project.delete({ where: { id }, select: { id: true } });
        await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: id, action: "DELETE", actor, at: now, diff: { number: row.number, name: row.name } });
      }),
    );
  } catch (e) {
    // Gerade eben zugeordnet: der Fremdschlüssel hält es fest.
    if (known(e, "P2003") || known(e, "P2014")) used();
    throw e;
  }
}
