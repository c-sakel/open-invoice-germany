/**
 * Blaettern auf der Belegseite: Nachbarn in der Reihenfolge der Belegliste (ohne deren Filter) und der naechste
 * ungebuchte Beleg. „Offen“ heisst wie bei den Hinweisen zur Zeitnaehe: buchbar, nicht abgelehnt, keine Dublette und
 * nicht vor dem Buchfuehrungsbeginn eingegangen.
 */
import { dbInternal } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { EDITABLE_STATUSES } from "@/domain/incoming/update";
import type { NextOpenDto } from "./IncomingBookingPanel";
import { bookingHref } from "./incoming-ui";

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

/** Bedingung „noch zu buchen“ (siehe oben). */
function openWhere(orgId: string, bookkeepingStart: Date | null | undefined): Prisma.IncomingInvoiceWhereInput {
  return {
    orgId,
    bookedEntryId: null,
    docType: { not: "OTHER" },
    status: { not: "REJECTED" },
    duplicateOfId: null,
    ...(bookkeepingStart ? { receivedAt: { gte: bookkeepingStart } } : {}),
  };
}

/** Naechster offener Beleg nach diesem in der Liste, am Ende wieder von oben; null, wenn keiner mehr offen ist. */
export async function nextOpenIncoming(orgId: string, current: Position): Promise<NextOpenDto | null> {
  const settings = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { bookkeepingStart: true } });
  const open = { ...openWhere(orgId, settings?.bookkeepingStart), id: { not: current.id } };
  const [count, following, first] = await Promise.all([
    dbInternal.incomingInvoice.count({ where: open }),
    dbInternal.incomingInvoice.findFirst({ where: { ...open, AND: [after(current)] }, orderBy: NEWEST_FIRST, select: { id: true } }),
    dbInternal.incomingInvoice.findFirst({ where: open, orderBy: NEWEST_FIRST, select: { id: true } }),
  ]);
  const next = following ?? first;
  return next ? { id: next.id, count } : null;
}

/** Buchhaltung aus: naechster Beleg ohne E-Rechnung, dessen Angaben noch fehlen; am Ende wieder von oben. */
export async function nextUnrecorded(orgId: string, current: Position): Promise<string | null> {
  const where: Prisma.IncomingInvoiceWhereInput = { orgId, kind: "OTHER", manualJson: null, docType: { not: "OTHER" }, status: { in: [...EDITABLE_STATUSES] }, duplicateOfId: null, id: { not: current.id } };
  const find = (more: Prisma.IncomingInvoiceWhereInput[]) => dbInternal.incomingInvoice.findFirst({ where: { ...where, AND: more }, orderBy: NEWEST_FIRST, select: { id: true } });
  return ((await find([after(current)])) ?? (await find([])))?.id ?? null;
}

export interface AccountingScope {
  /** Belege, die frueher eingegangen sind, werden hier nicht gebucht; null = keine Grenze. */
  bookkeepingStart: Date | null;
}

/** Buchhaltung eingeschaltet? Sonst null. */
export async function accountingScope(orgId: string): Promise<AccountingScope | null> {
  const s = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, bookkeepingStart: true } });
  return s?.enabled ? { bookkeepingStart: s.bookkeepingStart } : null;
}

/** Einstieg „N Belege jetzt buchen“: aeltester offener Beleg und Anzahl; null, wenn nichts offen oder die Buchhaltung aus ist. */
export async function bookingQueueStart(orgId: string): Promise<{ href: string; count: number } | null> {
  const scope = await accountingScope(orgId);
  if (!scope) return null;
  const open = openWhere(orgId, scope.bookkeepingStart);
  const [count, first] = await Promise.all([
    dbInternal.incomingInvoice.count({ where: open }),
    dbInternal.incomingInvoice.findFirst({ where: open, orderBy: OLDEST_FIRST, select: { id: true } }),
  ]);
  return first ? { href: bookingHref(first.id, 1), count } : null;
}

export interface BookingQueueDto {
  pos: number;
  total: number;
  /** Naechster offener Beleg der Reihe (juenger als dieser); null = dieser ist der letzte. */
  next: { href: string; id: string } | null;
}

/**
 * Reihe vom aeltesten zum neuesten offenen Beleg. Die Stelle steht nur in der Adresse, die Laenge ergibt sich aus den noch
 * offenen Belegen dahinter: Gebuchte und uebersprungene zaehlen als erledigt, neu eingegangene haengen sich hinten an.
 */
export async function bookingQueue(orgId: string, current: Position, pos: number): Promise<BookingQueueDto | null> {
  const scope = await accountingScope(orgId);
  if (!scope) return null;
  const where: Prisma.IncomingInvoiceWhereInput = { ...openWhere(orgId, scope.bookkeepingStart), AND: [before(current)] };
  const [rest, next] = await Promise.all([
    dbInternal.incomingInvoice.count({ where }),
    dbInternal.incomingInvoice.findFirst({ where, orderBy: OLDEST_FIRST, select: { id: true } }),
  ]);
  return { pos, total: pos + rest, next: next ? { id: next.id, href: bookingHref(next.id, pos + 1) } : null };
}

/** Knopf „Nächster offener Beleg“ nach dem Buchen: in der Reihe bleibt die Stelle in der Adresse erhalten. */
export function queueNextOpen(queue: BookingQueueDto): NextOpenDto | null {
  return queue.next ? { id: queue.next.href.slice("/eingang/".length), count: queue.total - queue.pos } : null;
}
