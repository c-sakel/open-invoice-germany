/**
 * Kostenstellen verwalten: auflisten, anlegen, ändern, archivieren, löschen. Löschen geht nur unbenutzt; sonst bliebe die
 * Auswertung früherer Zeiträume unvollständig. Jede Änderung steht im verketteten Änderungsprotokoll.
 */
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { InvalidOperationError, NotFoundError, ValidationError } from "@/domain/errors";
import { costCenterInputSchema } from "@/schemas/cost-center";
import { costCenterLabel } from "./label";

const ENTITY = "COST_CENTER";
const NOT_FOUND = "Kostenstelle nicht gefunden.";
type Db = Prisma.TransactionClient;

const SELECT = { id: true, number: true, name: true, archivedAt: true, _count: { select: { invoices: true, incomingInvoices: true, externalIncomes: true, recurringExpenses: true } } } as const satisfies Prisma.CostCenterSelect;

export interface CostCenterRow {
  id: string;
  number: string | null;
  name: string;
  archived: boolean;
  /** Zugeordnete Rechnungen, Belege, Einnahmen und regelmäßige Ausgaben. */
  useCount: number;
}

const rowOf = (r: Prisma.CostCenterGetPayload<{ select: typeof SELECT }>): CostCenterRow => ({
  id: r.id, number: r.number, name: r.name, archived: r.archivedAt !== null,
  useCount: r._count.invoices + r._count.incomingInvoices + r._count.externalIncomes + r._count.recurringExpenses,
});

const numeric = new Intl.Collator("de", { numeric: true });
/** Erst nach Nummer (100 vor 1000), dann ohne Nummer nach Name. */
const order = (a: { number: string | null; name: string }, b: { number: string | null; name: string }): number =>
  a.number !== null && b.number !== null ? numeric.compare(a.number, b.number) : a.number !== null ? -1 : b.number !== null ? 1 : numeric.compare(a.name, b.name);

/** Aktive zuerst, dann archivierte. */
export async function listCostCenters(orgId: string): Promise<CostCenterRow[]> {
  const rows = (await dbInternal.costCenter.findMany({ where: { orgId }, select: SELECT })).map(rowOf);
  return rows.sort((a, b) => Number(a.archived) - Number(b.archived) || order(a, b));
}

export interface CostCenterOption {
  id: string;
  label: string;
  archived: boolean;
}

/**
 * Auswahl für ein Feld: aktive Kostenstellen, dazu die schon zugeordnete, auch wenn sie archiviert ist. Leer heißt: kein
 * Feld zeigen.
 */
export async function costCenterOptions(orgId: string, currentId: string | null = null): Promise<CostCenterOption[]> {
  const rows = await dbInternal.costCenter.findMany({
    where: { orgId, OR: [{ archivedAt: null }, ...(currentId === null ? [] : [{ id: currentId }])] },
    select: { id: true, number: true, name: true, archivedAt: true },
  });
  return rows.sort(order).map((r) => ({ id: r.id, label: costCenterLabel(r), archived: r.archivedAt !== null }));
}

/** Auswahl für Listenfilter: auch archivierte, denn alte Belege tragen sie noch. */
export async function costCenterFilterOptions(orgId: string): Promise<CostCenterOption[]> {
  return (await listCostCenters(orgId)).map((r) => ({ id: r.id, label: costCenterLabel(r), archived: r.archived }));
}

/** Prüft eine neue Zuordnung: eigene Firma und nicht archiviert. */
export async function assertAssignable(db: Db, orgId: string, id: string): Promise<void> {
  const row = await db.costCenter.findFirst({ where: { id, orgId }, select: { archivedAt: true } });
  if (!row) throw new NotFoundError(NOT_FOUND);
  if (row.archivedAt !== null) throw new InvalidOperationError("Diese Kostenstelle ist archiviert.");
}

const known = (e: unknown, code: string): boolean => e instanceof Prisma.PrismaClientKnownRequestError && e.code === code;

async function assertFree(tx: Db, orgId: string, id: string | null, v: { number: string | null; name: string }): Promise<void> {
  const others = await tx.costCenter.findMany({ where: { orgId, ...(id === null ? {} : { id: { not: id } }) }, select: { number: true, name: true } });
  const same = (a: string | null, b: string | null): boolean => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
  if (others.some((o) => same(o.name, v.name))) throw new ValidationError("Diesen Namen gibt es schon.");
  if (others.some((o) => same(o.number, v.number))) throw new ValidationError("Diese Nummer gibt es schon.");
}

export async function saveCostCenter(orgId: string, id: string | null, raw: unknown, actor: string, now: Date = new Date()): Promise<{ id: string }> {
  const v = costCenterInputSchema.parse(raw);
  try {
    return await withChangeLogRetry(() =>
      dbInternal.$transaction(async (tx) => {
        const before = id === null ? null : await tx.costCenter.findFirst({ where: { id, orgId }, select: { number: true, name: true } });
        if (id !== null && before === null) throw new NotFoundError(NOT_FOUND);
        await assertFree(tx, orgId, id, v);
        if (id !== null && before !== null) {
          if (before.number === v.number && before.name === v.name) return { id };
          await tx.costCenter.update({ where: { id }, data: v, select: { id: true } });
          await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: id, action: "UPDATE", actor, at: now, diff: { from: before, to: { number: v.number, name: v.name } } });
          return { id };
        }
        const row = await tx.costCenter.create({ data: { orgId, ...v, createdBy: actor }, select: { id: true } });
        await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: row.id, action: "CREATE", actor, at: now, diff: { number: v.number, name: v.name } });
        return row;
      }),
    );
  } catch (e) {
    // Zwei gleichzeitige Eingaben: der eindeutige Index entscheidet.
    if (known(e, "P2002")) throw new ValidationError("Diesen Namen oder diese Nummer gibt es schon.");
    throw e;
  }
}

export async function setCostCenterArchived(orgId: string, id: string, archived: boolean, actor: string, now: Date = new Date()): Promise<void> {
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const row = await tx.costCenter.findFirst({ where: { id, orgId }, select: { archivedAt: true } });
      if (!row) throw new NotFoundError(NOT_FOUND);
      if ((row.archivedAt !== null) === archived) return;
      await tx.costCenter.update({ where: { id }, data: { archivedAt: archived ? now : null }, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: id, action: archived ? "ARCHIVE" : "RESTORE", actor, at: now, diff: {} });
    }),
  );
}

export async function deleteCostCenter(orgId: string, id: string, actor: string, now: Date = new Date()): Promise<void> {
  const used = (): never => {
    throw new InvalidOperationError("Diese Kostenstelle wird benutzt. Du kannst sie archivieren.");
  };
  try {
    await withChangeLogRetry(() =>
      dbInternal.$transaction(async (tx) => {
        const row = await tx.costCenter.findFirst({ where: { id, orgId }, select: SELECT });
        if (!row) throw new NotFoundError(NOT_FOUND);
        if (rowOf(row).useCount > 0) used();
        await tx.costCenter.delete({ where: { id }, select: { id: true } });
        await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: id, action: "DELETE", actor, at: now, diff: { number: row.number, name: row.name } });
      }),
    );
  } catch (e) {
    // Gerade eben zugeordnet: der Fremdschlüssel hält sie fest.
    if (known(e, "P2003") || known(e, "P2014")) used();
    throw e;
  }
}
