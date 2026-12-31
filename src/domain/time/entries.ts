/**
 * Zeiten je Kunde mit Start/Stopp-Uhr. Die Uhr laeuft auf dem Server (eine je Firma und Anmeldung), das Handy darf schlafen.
 * Ein Eintrag ist aenderbar, solange er auf keiner Rechnung steht.
 */
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { timeEntrySchema, timerStartSchema } from "@/schemas/time";
import { elapsedMinutes, MAX_ENTRY_MINUTES, timeCents } from "./calc";

const BILLED_TEXT = "Diese Zeit steht schon auf einer Rechnung und kann nicht mehr geändert werden.";

async function assertCustomer(orgId: string, customerId: string): Promise<void> {
  const c = await dbInternal.customer.findFirst({ where: { id: customerId, orgId }, select: { id: true } });
  if (!c) throw new NotFoundError("Kunde nicht gefunden.");
}

export async function saveTimeEntry(orgId: string, raw: unknown, actor: string, id?: string): Promise<string> {
  const v = timeEntrySchema.parse(raw);
  await assertCustomer(orgId, v.customerId);
  if (id === undefined) return (await dbInternal.timeEntry.create({ data: { ...v, orgId, createdBy: actor }, select: { id: true } })).id;
  const res = await dbInternal.timeEntry.updateMany({ where: { id, orgId, invoiceId: null }, data: v });
  if (res.count !== 1) await failClaimed(orgId, id);
  return id;
}

export async function deleteTimeEntry(orgId: string, id: string): Promise<void> {
  const res = await dbInternal.timeEntry.deleteMany({ where: { id, orgId, invoiceId: null } });
  if (res.count !== 1) await failClaimed(orgId, id);
}

async function failClaimed(orgId: string, id: string): Promise<never> {
  const row = await dbInternal.timeEntry.findFirst({ where: { id, orgId }, select: { id: true } });
  if (row) throw new ValidationError(BILLED_TEXT);
  throw new NotFoundError("Eintrag nicht gefunden.");
}

/* ---------- Uhr ---------- */

export interface RunningTimer {
  startedAt: Date;
  customerId: string;
  customerName: string;
  activity: string;
  rateCents: number;
}

export async function runningTimer(orgId: string, actor: string): Promise<RunningTimer | null> {
  const t = await dbInternal.timeTimer.findUnique({ where: { orgId_startedBy: { orgId, startedBy: actor } }, include: { customer: { select: { name: true } } } });
  return t === null ? null : { startedAt: t.startedAt, customerId: t.customerId, customerName: t.customer.name, activity: t.activity, rateCents: t.rateCents };
}

export async function startTimer(orgId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<void> {
  const v = timerStartSchema.parse(raw);
  await assertCustomer(orgId, v.customerId);
  try {
    await dbInternal.timeTimer.create({ data: { ...v, orgId, startedBy: actor, startedAt: now }, select: { id: true } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ValidationError("Es läuft schon eine Uhr. Bitte die Seite neu laden.");
    throw e;
  }
}

/** Haelt die Uhr an und traegt die Zeit am Tag des Starts ein. Loeschen und Eintragen in einer Transaktion: ein Klick, ein Eintrag. */
export async function stopTimer(orgId: string, actor: string, now: Date = new Date()): Promise<{ id: string; minutes: number }> {
  return dbInternal.$transaction(async (tx) => {
    const t = await tx.timeTimer.findUnique({ where: { orgId_startedBy: { orgId, startedBy: actor } } });
    if (!t) throw new ValidationError("Es läuft keine Uhr mehr. Bitte die Seite neu laden.");
    const minutes = elapsedMinutes(t.startedAt, now);
    if (minutes > MAX_ENTRY_MINUTES) throw new ValidationError("Die Uhr läuft seit mehr als 24 Stunden. Bitte verwerfen und die Zeit von Hand eintragen.");
    const gone = await tx.timeTimer.deleteMany({ where: { id: t.id } });
    if (gone.count !== 1) throw new ValidationError("Es läuft keine Uhr mehr. Bitte die Seite neu laden.");
    const row = await tx.timeEntry.create({
      data: { orgId, customerId: t.customerId, day: berlinDateKey(t.startedAt), minutes, activity: t.activity, rateCents: t.rateCents, billable: t.rateCents > 0, createdBy: actor },
      select: { id: true },
    });
    return { id: row.id, minutes };
  });
}

export async function discardTimer(orgId: string, actor: string): Promise<void> {
  await dbInternal.timeTimer.deleteMany({ where: { orgId, startedBy: actor } });
}

/* ---------- Listen ---------- */

/** OPEN = noch nicht berechnet, NOT_BILLABLE = wird nicht berechnet, DRAFT/BILLED = auf Rechnung, CANCELLED = Rechnung storniert. */
export type TimeState = "OPEN" | "NOT_BILLABLE" | "DRAFT" | "BILLED" | "CANCELLED";
export interface TimeRow {
  id: string;
  customerId: string;
  customerName: string;
  day: string;
  minutes: number;
  activity: string;
  rateCents: number;
  billable: boolean;
  amountCents: number;
  state: TimeState;
  invoiceId: string | null;
  invoiceNumber: string | null;
}

const LIST_INCLUDE = { customer: { select: { name: true } }, invoice: { select: { number: true, status: true } } } as const satisfies Prisma.TimeEntryInclude;

function toRow(r: Prisma.TimeEntryGetPayload<{ include: typeof LIST_INCLUDE }>): TimeRow {
  const state: TimeState =
    r.invoice === null ? (r.billable ? "OPEN" : "NOT_BILLABLE") : r.invoice.status === "CANCELLED" ? "CANCELLED" : r.invoice.status === "DRAFT" ? "DRAFT" : "BILLED";
  return {
    id: r.id, customerId: r.customerId, customerName: r.customer.name, day: r.day, minutes: r.minutes, activity: r.activity, rateCents: r.rateCents, billable: r.billable,
    amountCents: r.billable ? timeCents(r.minutes, r.rateCents) : 0, state, invoiceId: r.invoiceId, invoiceNumber: r.invoice?.number ?? null,
  };
}

/** Alle offenen, abrechenbaren Zeiten, aelteste zuerst. */
export async function openTimes(orgId: string, customerId?: string): Promise<TimeRow[]> {
  const rows = await dbInternal.timeEntry.findMany({
    where: { orgId, billable: true, invoiceId: null, ...(customerId !== undefined ? { customerId } : {}) },
    orderBy: [{ day: "asc" }, { createdAt: "asc" }],
    include: LIST_INCLUDE,
  });
  return rows.map(toRow);
}

/** Berechnete und nicht berechenbare Zeiten, neueste zuerst. */
export async function doneTimes(orgId: string, take: number): Promise<TimeRow[]> {
  const rows = await dbInternal.timeEntry.findMany({
    where: { orgId, OR: [{ billable: false }, { invoiceId: { not: null } }] },
    orderBy: [{ day: "desc" }, { createdAt: "desc" }],
    take,
    include: LIST_INCLUDE,
  });
  return rows.map(toRow);
}

export async function getTimeEntry(orgId: string, id: string): Promise<TimeRow | null> {
  const row = await dbInternal.timeEntry.findFirst({ where: { id, orgId }, include: LIST_INCLUDE });
  return row === null ? null : toRow(row);
}

/** Zuletzt verwendeter Stundensatz je Kunde; unter `""` der zuletzt ueberhaupt verwendete. */
export async function lastRates(orgId: string): Promise<Record<string, number>> {
  const rows = await dbInternal.timeEntry.findMany({ where: { orgId, rateCents: { gt: 0 } }, orderBy: { createdAt: "desc" }, distinct: ["customerId"], select: { customerId: true, rateCents: true } });
  const out: Record<string, number> = rows[0] ? { "": rows[0].rateCents } : {};
  for (const r of rows) out[r.customerId] = r.rateCents;
  return out;
}
