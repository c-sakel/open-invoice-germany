/**
 * Regelmaessige Ausgaben anlegen, aendern, pausieren, beenden; Termine auslassen; Erinnerung erledigen. Jede Aenderung
 * steht im Aenderungsprotokoll. Belege, Zahlungen und Buchungen bleiben unberuehrt.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey } from "@/lib/berlin-time";
import { lockOrganization } from "@/lib/db-lock";
import { anchorDayOf, isIsoDay, isoDayDate, isoDayOf } from "@/lib/iso-day";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { assertAssignable } from "@/domain/cost-center/manage";
import { bankIbanHash } from "@/domain/bank/suggest";
import { normalizeName } from "@/domain/incoming/receive";
import { SUPPLIER_KEY_SELECT, supplierKeysOf } from "@/domain/incoming/supplier-keys";
import { expenseInputSchema, expenseSourceSchema, type ExpenseInterval, type ExpenseSource, type ExpenseStatus } from "@/schemas/expense";
import { syncExpenses } from "./overview";
import { dueDays, nextDueDay } from "./schedule";
import { prefillExpense } from "./suggest";
import { changesOf, recordedTx } from "@/domain/audit/record";

const ENTITY = "RECURRING_EXPENSE";
const NOT_FOUND = "Regelmäßige Ausgabe nicht gefunden.";
type Tx = Prisma.TransactionClient;
export type SupplierColumns = Pick<Prisma.RecurringExpenseUncheckedCreateInput, "supplierContactId" | "supplierVatId" | "supplierIbanHash" | "supplierName">;

/** Merkmale des Lieferanten aus dem Beleg bzw. der Zahlung, sonst nur der Name. */
export async function supplierColumnsOf(orgId: string, source: ExpenseSource | null, name: string): Promise<SupplierColumns> {
  if (source?.kind === "RECEIPT") {
    const row = await dbInternal.incomingInvoice.findFirst({ where: { id: source.id, orgId }, select: SUPPLIER_KEY_SELECT });
    if (!row) throw new NotFoundError("Beleg nicht gefunden.");
    const { keys } = supplierKeysOf(row);
    return { supplierContactId: keys.CONTACT ?? null, supplierVatId: keys.VAT ?? null, supplierIbanHash: keys.IBAN ?? null, supplierName: keys.NAME ?? null };
  }
  if (source?.kind === "PAYMENT") {
    const tx = await dbInternal.bankTransaction.findFirst({ where: { id: source.id, orgId, direction: "DBIT" }, select: { counterpartyName: true, counterpartyIban: true } });
    if (!tx) throw new NotFoundError("Zahlung nicht gefunden.");
    return { supplierContactId: null, supplierVatId: null, supplierIbanHash: bankIbanHash(tx.counterpartyIban), supplierName: normalizeName(tx.counterpartyName) };
  }
  return { supplierContactId: null, supplierVatId: null, supplierIbanHash: null, supplierName: normalizeName(name) };
}

const log = (tx: Tx, orgId: string, id: string, action: string, actor: string, at: Date, diff: unknown) => appendChangeLog(tx, { orgId, entity: ENTITY, entityId: id, action, actor, at, diff });

function dataOf(raw: unknown) {
  const v = expenseInputSchema.parse(raw);
  return { input: v, columns: { name: v.name, interval: v.interval, amountCents: v.amountCents, receiptExpected: v.receiptExpected, cancelNote: v.cancelNote || null, remindOn: v.remindOn === null ? null : isoDayDate(v.remindOn), ...(v.costCenterId !== undefined ? { costCenterId: v.costCenterId } : {}) } };
}

/** Diff ohne Notiztext (nur, ob es eine gibt). */
const diffOf = (v: ReturnType<typeof dataOf>["input"]) => ({ name: v.name, interval: v.interval, amountCents: v.amountCents, nextDue: v.nextDue, receiptExpected: v.receiptExpected, remindOn: v.remindOn, cancelNote: v.cancelNote !== "", ...(v.costCenterId !== undefined ? { costCenterId: v.costCenterId } : {}) });

export async function createExpense(orgId: string, raw: unknown, rawSource: unknown, actor: string, now: Date = new Date()): Promise<string> {
  const { input, columns } = dataOf(raw);
  const source = rawSource == null ? null : expenseSourceSchema.parse(rawSource);
  const supplier = await supplierColumnsOf(orgId, source, input.name);
  const id = await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const same = await tx.recurringExpense.findFirst({ where: { orgId, status: { in: ["ACTIVE", "PAUSED"] }, name: input.name, interval: input.interval, amountCents: input.amountCents }, select: { id: true } });
      if (same) throw new ValidationError(`„${input.name}“ mit diesem Betrag steht schon in der Liste.`);
      if (input.costCenterId) await assertAssignable(tx, orgId, input.costCenterId);
      const row = await tx.recurringExpense.create({ data: { orgId, ...columns, ...supplier, anchorDay: anchorDayOf(input.nextDue), firstDue: isoDayDate(input.nextDue), createdBy: actor, updatedBy: actor }, select: { id: true } });
      await log(tx, orgId, row.id, "CREATE", actor, now, diffOf(input));
      return row.id;
    }),
  );
  await syncExpenses(orgId, now);
  return id;
}

async function rowOf(tx: Tx, orgId: string, id: string) {
  const row = await tx.recurringExpense.findFirst({ where: { id, orgId, status: { not: "DISMISSED" } } });
  if (!row) throw new NotFoundError(NOT_FOUND);
  return row;
}

const termsOf = (row: { interval: string; anchorDay: number; firstDue: Date }) => ({ interval: row.interval as ExpenseInterval, anchorDay: row.anchorDay, firstDue: isoDayOf(row.firstDue) });

/** Aendert die Angaben. Bleiben Rhythmus und naechster Termin gleich, bleiben auch offene fruehere Termine stehen. */
export async function updateExpense(orgId: string, id: string, raw: unknown, actor: string, now: Date = new Date()): Promise<void> {
  const { input, columns } = dataOf(raw);
  await syncExpenses(orgId, now); // Gefundenes nach den alten Angaben festhalten.
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const row = await rowOf(tx, orgId, id);
      if (input.costCenterId && input.costCenterId !== row.costCenterId) await assertAssignable(tx, orgId, input.costCenterId);
      const sameDates = row.interval === input.interval && nextDueDay(termsOf(row), berlinDateKey(now)) === input.nextDue;
      const remindChanged = (row.remindOn === null ? null : isoDayOf(row.remindOn)) !== input.remindOn;
      await tx.recurringExpense.update({
        where: { id: row.id },
        data: { ...columns, ...(sameDates ? {} : { firstDue: isoDayDate(input.nextDue), anchorDay: anchorDayOf(input.nextDue) }), ...(remindChanged ? { reminderDoneAt: null } : {}), updatedBy: actor },
        select: { id: true },
      });
      const before = { name: row.name, interval: row.interval, amountCents: row.amountCents, nextDue: nextDueDay(termsOf(row), berlinDateKey(now)), receiptExpected: row.receiptExpected, remindOn: row.remindOn === null ? null : isoDayOf(row.remindOn), cancelNote: row.cancelNote !== null, ...(input.costCenterId !== undefined ? { costCenterId: row.costCenterId } : {}) };
      const changes = changesOf({ values: before, hidden: { cancelNoteText: row.cancelNote } }, { values: diffOf(input), hidden: { cancelNoteText: columns.cancelNote } });
      await log(tx, orgId, id, "UPDATE", actor, now, { name: input.name, changes });
    }),
  );
  await syncExpenses(orgId, now);
}

/** Pausieren, beenden, fortsetzen. Beim Fortsetzen zaehlt erst der naechste Termin; die Pause wird nicht nachgefordert. */
export async function setExpenseStatus(orgId: string, id: string, status: Exclude<ExpenseStatus, "DISMISSED">, actor: string, now: Date = new Date()): Promise<void> {
  await syncExpenses(orgId, now);
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const row = await rowOf(tx, orgId, id);
      if (row.status === status) return;
      const firstDue = status === "ACTIVE" ? { firstDue: isoDayDate(nextDueDay(termsOf(row), berlinDateKey(now))) } : {};
      await tx.recurringExpense.update({ where: { id: row.id }, data: { status, ...firstDue, updatedBy: actor }, select: { id: true } });
      await log(tx, orgId, id, "STATUS", actor, now, { from: row.status, to: status });
    }),
  );
}

/** "Fällt aus": zu diesem Termin kommt nichts mehr. `skipped = false` nimmt das zurueck. */
export async function setOccurrenceSkipped(orgId: string, id: string, due: string, skipped: boolean, actor: string, now: Date = new Date()): Promise<void> {
  if (!isIsoDay(due)) throw new ValidationError("Termin: ungültiges Datum.");
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const row = await rowOf(tx, orgId, id);
      const dueOn = isoDayDate(due);
      const known = await tx.recurringExpenseOccurrence.findUnique({ where: { expenseId_dueOn: { expenseId: row.id, dueOn } }, select: { id: true } });
      if (!known && !dueDays(termsOf(row), due).includes(due)) throw new ValidationError("Diesen Termin gibt es nicht.");
      const data = { skippedAt: skipped ? now : null, skippedBy: skipped ? actor : null };
      await tx.recurringExpenseOccurrence.upsert({ where: { expenseId_dueOn: { expenseId: row.id, dueOn } }, create: { orgId, expenseId: row.id, dueOn, ...data }, update: data, select: { id: true } });
      await log(tx, orgId, id, skipped ? "SKIP" : "UNSKIP", actor, now, { due });
    }),
  );
}

export async function finishReminder(orgId: string, id: string, actor: string, now: Date = new Date()): Promise<void> {
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const row = await rowOf(tx, orgId, id);
      if (row.reminderDoneAt !== null) return;
      await tx.recurringExpense.update({ where: { id: row.id }, data: { reminderDoneAt: now, updatedBy: actor }, select: { id: true } });
      await log(tx, orgId, id, "REMINDER_DONE", actor, now, {});
    }),
  );
}

/** Vorschlag ablehnen: Der Lieferant wird nicht mehr vorgeschlagen. */
export async function dismissSuggestion(orgId: string, rawSource: unknown, actor: string, now: Date = new Date()): Promise<void> {
  const source = expenseSourceSchema.parse(rawSource);
  const found = await prefillExpense(orgId, source, now);
  if (!found) throw new NotFoundError("Vorschlag nicht gefunden.");
  const supplier = await supplierColumnsOf(orgId, source, found.name);
  const nextDue = { anchorDay: anchorDayOf(found.nextDue), firstDue: isoDayDate(found.nextDue) };
  await recordedTx(orgId, async (tx) => {
    const row = await tx.recurringExpense.create({ data: { orgId, name: found.name.slice(0, 120), interval: found.interval, amountCents: found.amountCents, ...nextDue, ...supplier, status: "DISMISSED", createdBy: actor, updatedBy: actor }, select: { id: true, name: true } });
    await log(tx, orgId, row.id, "DISMISS_SUGGESTION", actor, now, { name: row.name, amountCents: found.amountCents });
  });
}
