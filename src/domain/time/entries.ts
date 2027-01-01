/**
 * Zeiten je Kunde und Projekt mit Start/Stopp-Uhr. Die Uhr laeuft auf dem Server (eine je Firma und Anmeldung), das Handy darf
 * schlafen. Ein Eintrag ist aenderbar, solange er auf keiner Rechnung steht. `createdBy` ist die Person, deren Zeit es ist.
 */
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { BERLIN_TZ, berlinDateKey } from "@/lib/berlin-time";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { projectLabel, proposedRate } from "@/domain/project/label";
import { assertProjectAssignable } from "@/domain/project/manage";
import { projectWhere } from "@/schemas/project";
import { timeEntrySchema, timerStartSchema, type TimeFilter } from "@/schemas/time";
import { addMinutes, elapsedMinutes, MAX_ENTRY_MINUTES, minutesBetween, timeCents } from "./calc";
import { assertPerson, personNames } from "./people";
import { recordCreated, recordedChange, recordedTx } from "@/domain/audit/record";

const BILLED_TEXT = "Diese Zeit steht schon auf einer Rechnung und kann nicht mehr geändert werden.";

async function assertCustomer(orgId: string, customerId: string): Promise<void> {
  const c = await dbInternal.customer.findFirst({ where: { id: customerId, orgId }, select: { id: true } });
  if (!c) throw new NotFoundError("Kunde nicht gefunden.");
}

interface Target {
  customerId: string | null;
  projectId: string | null;
  rateCents?: number;
  billable?: boolean;
}
/** Kunde, Satz und „berechnen“ aus Eingabe, Projekt und Kunde. Vorrang beim Satz: Eingabe, Projekt, zuletzt beim Kunden. */
async function resolveTarget(orgId: string, v: Target, old: { projectId: string | null; customerId: string } | null): Promise<{ customerId: string; projectId: string | null; rateCents: number; billable: boolean }> {
  const project =
    v.projectId === null ? null
    : v.projectId === old?.projectId ? await dbInternal.project.findFirst({ where: { id: v.projectId, orgId }, select: { customerId: true, rateCents: true } })
    : await assertProjectAssignable(dbInternal, orgId, v.projectId);
  // Ein gespeicherter Eintrag behaelt seinen Kunden, auch wenn das Projekt spaeter einen anderen bekam.
  if (project?.customerId && v.customerId !== null && v.customerId !== project.customerId && !(v.projectId === old?.projectId && v.customerId === old?.customerId)) throw new ValidationError("Das Projekt gehört zu einem anderen Kunden.");
  const customerId = v.customerId ?? project?.customerId ?? null;
  if (customerId === null) throw new ValidationError("Das Projekt hat keinen Kunden. Bitte wähle, für wen die Zeit ist.");
  await assertCustomer(orgId, customerId);
  const rate = v.rateCents ?? proposedRate(project, customerId, project?.rateCents == null ? await lastRates(orgId) : {});
  const billable = v.billable ?? (rate !== 0);
  if (billable && !rate) throw new ValidationError("Bitte einen Stundensatz eingeben oder „Dem Kunden berechnen“ ausschalten.");
  return { customerId, projectId: v.projectId, rateCents: rate ?? 0, billable };
}

export async function saveTimeEntry(orgId: string, raw: unknown, actor: string, id?: string): Promise<string> {
  const { person, minutes, startTime, endTime, day, activity, ...target } = timeEntrySchema.parse(raw);
  const old = id === undefined ? null : await dbInternal.timeEntry.findFirst({ where: { id, orgId }, select: { projectId: true, customerId: true } });
  if (id !== undefined && old === null) throw new NotFoundError("Eintrag nicht gefunden.");
  const data = { ...(await resolveTarget(orgId, target, old)), day, activity, startTime, endTime, minutes: minutes ?? minutesBetween(startTime!, endTime!) };
  const createdBy = person === undefined || person === actor ? undefined : await assertPerson(orgId, person);
  if (id === undefined) {
    return recordedTx(orgId, async (tx) => {
      const created = await tx.timeEntry.create({ data: { ...data, orgId, createdBy: createdBy ?? actor }, select: { id: true } });
      await recordCreated(tx, { orgId, actor }, "TIME_ENTRY", created.id);
      return created.id;
    });
  }
  const res = await recordedChange({ orgId, actor }, { table: "TIME_ENTRY", where: { id, orgId } }, (tx) =>
    tx.timeEntry.updateMany({ where: { id, orgId, invoiceId: null }, data: { ...data, ...(person === undefined ? {} : { createdBy: createdBy ?? actor }) } }),
  );
  if (res.count !== 1) await failClaimed(orgId, id);
  return id;
}

/** Teil-Update (REST, MCP): Weggelassenes bleibt. Neue Uhrzeiten ohne Dauer rechnen die Dauer neu, eine neue Dauer ohne Uhrzeiten nimmt unpassende Uhrzeiten weg. */
export async function patchTimeEntry(orgId: string, id: string, patch: Record<string, unknown>, actor: string): Promise<string> {
  const old = await getTimeEntry(orgId, id);
  if (!old) throw new NotFoundError("Eintrag nicht gefunden.");
  const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  const times = "startTime" in given || "endTime" in given;
  const merged: Record<string, unknown> = {
    customerId: old.customerId, projectId: old.projectId, day: old.day, minutes: old.minutes, startTime: old.startTime, endTime: old.endTime, activity: old.activity, rateCents: old.rateCents, billable: old.billable,
    ...(typeof given.projectId === "string" && given.projectId !== old.projectId && !("customerId" in given) ? { customerId: (await dbInternal.project.findFirst({ where: { id: given.projectId, orgId }, select: { customerId: true } }))?.customerId ?? old.customerId } : {}),
    ...(times && !("minutes" in given) && given.startTime !== null ? { minutes: undefined } : {}),
    ...(!times && typeof given.minutes === "number" && old.startTime !== null && old.endTime !== null && given.minutes > minutesBetween(old.startTime, old.endTime) ? { startTime: null, endTime: null } : {}),
    ...given,
  };
  return saveTimeEntry(orgId, merged, actor, id);
}

/** Loescht eine noch nicht berechnete Zeit; was drinstand, bleibt im Aenderungsprotokoll. */
export async function deleteTimeEntry(orgId: string, id: string, actor: string = "system"): Promise<void> {
  const res = await recordedChange({ orgId, actor }, { table: "TIME_ENTRY", where: { id, orgId } }, (tx) => tx.timeEntry.deleteMany({ where: { id, orgId, invoiceId: null } }));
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
  projectId: string | null;
  projectName: string | null;
  projectColor: string | null;
  activity: string;
  rateCents: number;
}

export async function runningTimer(orgId: string, actor: string): Promise<RunningTimer | null> {
  const t = await dbInternal.timeTimer.findUnique({ where: { orgId_startedBy: { orgId, startedBy: actor } }, include: { customer: { select: { name: true } }, project: { select: { number: true, name: true, color: true } } } });
  return t === null ? null : { startedAt: t.startedAt, customerId: t.customerId, customerName: t.customer.name, projectId: t.projectId, projectName: t.project && projectLabel(t.project), projectColor: t.project?.color ?? null, activity: t.activity, rateCents: t.rateCents };
}

export async function startTimer(orgId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<void> {
  const { activity, ...target } = timerStartSchema.parse(raw);
  const { customerId, projectId, rateCents } = await resolveTarget(orgId, { ...target, billable: target.rateCents === 0 ? false : undefined }, null);
  try {
    await dbInternal.timeTimer.create({ data: { customerId, projectId, rateCents, activity, orgId, startedBy: actor, startedAt: now }, select: { id: true } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ValidationError("Es läuft schon eine Uhr. Halte sie zuerst an.");
    throw e;
  }
}

/** Uhrzeit in Berlin, „08:30“. */
const berlinClock = (d: Date): string => new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: BERLIN_TZ }).format(d);

/** Haelt die Uhr an und traegt die Zeit am Tag des Starts ein. Loeschen und Eintragen in einer Transaktion: ein Klick, ein Eintrag. */
export async function stopTimer(orgId: string, actor: string, now: Date = new Date()): Promise<{ id: string; minutes: number }> {
  return recordedTx(orgId, async (tx) => {
    const t = await tx.timeTimer.findUnique({ where: { orgId_startedBy: { orgId, startedBy: actor } } });
    if (!t) throw new ValidationError("Gerade läuft keine Uhr.");
    const minutes = elapsedMinutes(t.startedAt, now);
    if (minutes > MAX_ENTRY_MINUTES) throw new ValidationError("Die Uhr läuft seit mehr als 24 Stunden. Bitte verwerfen und die Zeit von Hand eintragen.");
    const gone = await tx.timeTimer.deleteMany({ where: { id: t.id } });
    if (gone.count !== 1) throw new ValidationError("Gerade läuft keine Uhr.");
    const startTime = berlinClock(t.startedAt);
    const row = await tx.timeEntry.create({
      data: { orgId, customerId: t.customerId, projectId: t.projectId, day: berlinDateKey(t.startedAt), minutes, startTime, endTime: addMinutes(startTime, minutes), activity: t.activity, rateCents: t.rateCents, billable: t.rateCents > 0, createdBy: actor },
      select: { id: true },
    });
    await recordCreated(tx, { orgId, actor, at: now }, "TIME_ENTRY", row.id);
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
  projectId: string | null;
  projectName: string | null;
  projectColor: string | null;
  day: string;
  minutes: number;
  startTime: string | null;
  endTime: string | null;
  /** Benutzer, dessen Zeit es ist. */
  person: string;
  activity: string;
  rateCents: number;
  billable: boolean;
  amountCents: number;
  state: TimeState;
  invoiceId: string | null;
  invoiceNumber: string | null;
}

const LIST_INCLUDE = { customer: { select: { name: true } }, project: { select: { number: true, name: true, color: true } }, invoice: { select: { number: true, status: true } } } as const satisfies Prisma.TimeEntryInclude;

function toRow(r: Prisma.TimeEntryGetPayload<{ include: typeof LIST_INCLUDE }>): TimeRow {
  const state: TimeState =
    r.invoice === null ? (r.billable ? "OPEN" : "NOT_BILLABLE") : r.invoice.status === "CANCELLED" ? "CANCELLED" : r.invoice.status === "DRAFT" ? "DRAFT" : "BILLED";
  return {
    id: r.id, customerId: r.customerId, customerName: r.customer.name, projectId: r.projectId, projectName: r.project && projectLabel(r.project), projectColor: r.project?.color ?? null,
    day: r.day, minutes: r.minutes, startTime: r.startTime, endTime: r.endTime, person: r.createdBy, activity: r.activity, rateCents: r.rateCents, billable: r.billable,
    amountCents: r.billable ? timeCents(r.minutes, r.rateCents) : 0, state, invoiceId: r.invoiceId, invoiceNumber: r.invoice?.number ?? null,
  };
}

/** Alle offenen, abrechenbaren Zeiten, aelteste zuerst. */
export async function openTimes(orgId: string, customerId?: string, projectId?: string): Promise<TimeRow[]> {
  const rows = await dbInternal.timeEntry.findMany({
    where: { orgId, billable: true, invoiceId: null, ...(customerId !== undefined ? { customerId } : {}), ...(projectId !== undefined ? { projectId } : {}) },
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

const STATE_WHERE: Record<NonNullable<TimeFilter["state"]>, Prisma.TimeEntryWhereInput> = {
  open: { billable: true, invoiceId: null },
  free: { billable: false },
  draft: { invoice: { is: { status: "DRAFT" } } },
  billed: { invoice: { is: { status: { notIn: ["DRAFT", "CANCELLED"] } } } },
};
/** Filter plus Rechnung (Nachweis zu einer Rechnung). */
export type TimeScope = TimeFilter & { invoiceId?: string };
export function timesWhere(orgId: string, f: TimeScope): Prisma.TimeEntryWhereInput {
  return {
    orgId,
    ...(f.invoiceId === undefined ? {} : { invoiceId: f.invoiceId }),
    ...(f.projectId === undefined ? {} : projectWhere(f.projectId)),
    ...(f.customerId === undefined ? {} : { customerId: f.customerId }),
    ...(f.person === undefined ? {} : { createdBy: f.person }),
    ...(f.from === undefined && f.to === undefined ? {} : { day: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } }),
    ...(f.state === undefined ? {} : STATE_WHERE[f.state]),
  };
}

export type NamedTimeRow = TimeRow & { personName: string };
/** Gefilterte Zeiten mit Summen ueber alle Treffer; `order: "asc"` fuer Nachweis und Export. */
export async function listTimes(orgId: string, f: TimeScope, page: { take?: number; skip?: number; order?: "asc" | "desc" } = {}): Promise<{ rows: NamedTimeRow[]; total: number; minutes: number; amountCents: number }> {
  const where = timesWhere(orgId, f);
  const order = page.order ?? "desc";
  const [rows, all] = await Promise.all([
    dbInternal.timeEntry.findMany({ where, orderBy: [{ day: order }, { startTime: { sort: order, nulls: "last" } }, { createdAt: order }, { id: "asc" }], take: page.take, skip: page.skip, include: LIST_INCLUDE }),
    dbInternal.timeEntry.findMany({ where, select: { minutes: true, rateCents: true, billable: true } }),
  ]);
  const names = await personNames(rows.map((r) => r.createdBy));
  return {
    rows: rows.map((r) => ({ ...toRow(r), personName: names.get(r.createdBy)!.name })),
    total: all.length,
    minutes: all.reduce((s, r) => s + r.minutes, 0),
    amountCents: all.reduce((s, r) => s + (r.billable ? timeCents(r.minutes, r.rateCents) : 0), 0),
  };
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

/** Zuletzt benutzte Taetigkeiten als Vorschlaege, neueste zuerst. */
export async function recentActivities(orgId: string, projectId?: string): Promise<string[]> {
  const rows = await dbInternal.timeEntry.findMany({ where: { orgId, ...(projectId === undefined ? {} : { projectId }) }, orderBy: { createdAt: "desc" }, take: 300, select: { activity: true } });
  const seen = new Map<string, string>();
  for (const { activity } of rows) if (!seen.has(activity.toLocaleLowerCase("de"))) seen.set(activity.toLocaleLowerCase("de"), activity);
  return [...seen.values()].slice(0, 30);
}
