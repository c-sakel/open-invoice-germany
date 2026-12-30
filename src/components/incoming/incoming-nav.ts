/**
 * Blaettern auf der Belegseite: Nachbarn in der Reihenfolge der Belegliste (ohne deren Filter) und der naechste
 * ungebuchte Beleg. „Offen“ heisst wie bei den Hinweisen zur Zeitnaehe: buchbar, nicht abgelehnt, keine Dublette und
 * nicht vor dem Buchfuehrungsbeginn eingegangen.
 */
import { dbInternal } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import type { NextOpenDto } from "./IncomingBookingPanel";

const NEWEST_FIRST: Prisma.IncomingInvoiceOrderByWithRelationInput[] = [{ receivedAt: "desc" }, { id: "desc" }];
const OLDEST_FIRST: Prisma.IncomingInvoiceOrderByWithRelationInput[] = [{ receivedAt: "asc" }, { id: "asc" }];

interface Position {
  id: string;
  receivedAt: Date;
}

const after = (p: Position): Prisma.IncomingInvoiceWhereInput => ({ OR: [{ receivedAt: { lt: p.receivedAt } }, { receivedAt: p.receivedAt, id: { lt: p.id } }] });
const before = (p: Position): Prisma.IncomingInvoiceWhereInput => ({ OR: [{ receivedAt: { gt: p.receivedAt } }, { receivedAt: p.receivedAt, id: { gt: p.id } }] });

export async function incomingNeighbors(orgId: string, current: Position): Promise<{ prevId: string | null; nextId: string | null }> {
  const find = (where: Prisma.IncomingInvoiceWhereInput, orderBy: Prisma.IncomingInvoiceOrderByWithRelationInput[]) =>
    dbInternal.incomingInvoice.findFirst({ where: { orgId, AND: [where] }, orderBy, select: { id: true } });
  const [prev, next] = await Promise.all([find(before(current), OLDEST_FIRST), find(after(current), NEWEST_FIRST)]);
  return { prevId: prev?.id ?? null, nextId: next?.id ?? null };
}

/** Naechster offener Beleg nach diesem in der Liste, am Ende wieder von oben; null, wenn keiner mehr offen ist. */
export async function nextOpenIncoming(orgId: string, current: Position): Promise<NextOpenDto | null> {
  const settings = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { bookkeepingStart: true } });
  const open: Prisma.IncomingInvoiceWhereInput = {
    orgId,
    id: { not: current.id },
    bookedEntryId: null,
    docType: { not: "OTHER" },
    status: { not: "REJECTED" },
    duplicateOfId: null,
    ...(settings?.bookkeepingStart ? { receivedAt: { gte: settings.bookkeepingStart } } : {}),
  };
  const [count, following, first] = await Promise.all([
    dbInternal.incomingInvoice.count({ where: open }),
    dbInternal.incomingInvoice.findFirst({ where: { ...open, AND: [after(current)] }, orderBy: NEWEST_FIRST, select: { id: true } }),
    dbInternal.incomingInvoice.findFirst({ where: open, orderBy: NEWEST_FIRST, select: { id: true } }),
  ]);
  const next = following ?? first;
  return next ? { id: next.id, count } : null;
}
