/**
 * Gemeinsame Aktionen der schreibenden Buchhaltungsschnittstellen. REST (`/api/v1/IncomingInvoice/{id}/...`,
 * `/api/v1/Accounting/...`) und MCP rufen dieselben Funktionen mit denselben Zod-Schemas auf; hier liegen die Pruefungen,
 * die nicht in den Domaenendiensten stehen (Zahlung gehoert zu Beleg UND Firma) und die Serialisierung.
 */
import { dbInternal } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { setIncomingFxRate } from "@/domain/accounting/incoming/fx";
import { bookIncomingInvoice, reverseIncomingBooking } from "@/domain/accounting/incoming/book";
import { recordIncomingPayment, reverseIncomingPayment } from "@/domain/accounting/incoming/payment";
import { getIncomingAccounting } from "@/domain/accounting/incoming/read";
import { createManualEntry, reverseJournalEntry } from "@/domain/accounting/manual-entry";
import { closePeriod, listPeriods } from "@/domain/accounting/period";
import {
  addMissingAccount,
  bookInNextOpenMonth,
  clarifyDismissSchema,
  clarifyListQuerySchema,
  clarifyMissingAccountSchema,
  clarifyResolveSchema,
  clarifyRetrySchema,
  confirmIstCredit,
  dismissTask,
  listClarifications,
  previewIstCredit,
  resolveManually,
  retryTasks,
} from "@/domain/accounting/clarify";
import { periodCloseSchema } from "@/schemas/accounting";
import { accountingIdSchema, incomingFxRateInputSchema, istCreditConfirmSchema, periodListQuerySchema } from "@/schemas/accounting-api";
import { allocationSaveSchema, incomingBookSchema, incomingPaymentSchema, reverseReasonSchema } from "@/schemas/accounting-incoming";
import { manualEntrySchema } from "@/schemas/accounting";
import {
  serializeAddedAccount,
  serializeBookResult,
  serializeClarificationCounts,
  serializeClarificationItem,
  serializeClosePeriod,
  serializeDismissed,
  serializeIncomingAccounting,
  serializeIstCreditPreview,
  serializeManualEntry,
  serializeNextMonth,
  serializePaymentResult,
  serializePeriod,
  serializeResolution,
  serializeRetryResult,
  serializeReversal,
} from "@/api/serializers/accounting-incoming";

/** Meldung bei fehlendem Idempotency-Key (Pflicht bei allen buchenden POST-Aufrufen). */
export const IDEMPOTENCY_REQUIRED = "Idempotency-Key ist bei Buchungen Pflicht.";

const PAYMENT_NOT_FOUND = "Zahlung nicht gefunden.";
const ENTRY_NOT_FOUND = "Buchung nicht gefunden.";
const TASK_NOT_FOUND = "Buchungsaufgabe nicht gefunden.";

/** Vorab-Pruefung im Org-Scope: fremde oder unbekannte Id -> 404 (wie bei Zahlungen). */
async function assertEntryOfOrg(orgId: string, id: string): Promise<string> {
  const entryId = accountingIdSchema.safeParse(id);
  const row = entryId.success ? await dbInternal.journalEntry.findFirst({ where: { id: entryId.data, orgId }, select: { id: true } }) : null;
  if (!row) throw new NotFoundError(ENTRY_NOT_FOUND);
  return row.id;
}

async function assertTaskOfOrg(orgId: string, id: string): Promise<string> {
  const taskId = accountingIdSchema.safeParse(id);
  const row = taskId.success ? await dbInternal.postingTask.findFirst({ where: { id: taskId.data, orgId }, select: { id: true } }) : null;
  if (!row) throw new NotFoundError(TASK_NOT_FOUND);
  return row.id;
}

export async function readIncomingAccounting(orgId: string, id: string) {
  return serializeIncomingAccounting(await getIncomingAccounting(orgId, id));
}

export async function saveAllocation(orgId: string, id: string, raw: unknown, actor: string) {
  const input = allocationSaveSchema.parse(raw);
  await saveIncomingAllocation(orgId, id, input, actor);
  return serializeIncomingAccounting(await getIncomingAccounting(orgId, id));
}

export async function saveFxRate(orgId: string, id: string, raw: unknown, actor: string) {
  const { rate } = incomingFxRateInputSchema.parse(raw);
  await setIncomingFxRate(orgId, id, { rateMicros: rate }, actor);
  return serializeIncomingAccounting(await getIncomingAccounting(orgId, id));
}

export async function bookIncoming(orgId: string, id: string, raw: unknown, actor: string) {
  return serializeBookResult(await bookIncomingInvoice(orgId, id, incomingBookSchema.parse(raw), actor));
}

export async function reverseBooking(orgId: string, id: string, raw: unknown, actor: string) {
  return serializeReversal(await reverseIncomingBooking(orgId, id, reverseReasonSchema.parse(raw), actor));
}

export async function recordPayment(orgId: string, id: string, raw: unknown, actor: string) {
  return serializePaymentResult(await recordIncomingPayment(orgId, id, incomingPaymentSchema.parse(raw), actor));
}

/** Die Zahlung muss zum Beleg UND zur Firma gehoeren; der Domaenendienst kennt nur die Zahlungs-Id. Sonst 404. */
export async function reversePayment(orgId: string, incomingInvoiceId: string, paymentId: string, raw: unknown, actor: string) {
  const input = reverseReasonSchema.parse(raw);
  const own =
    paymentId.length > 0 && paymentId.length <= 64 && incomingInvoiceId.length > 0 && incomingInvoiceId.length <= 64
      ? await dbInternal.incomingPayment.findFirst({ where: { id: paymentId, orgId, incomingInvoiceId }, select: { id: true } })
      : null;
  if (!own) throw new NotFoundError(PAYMENT_NOT_FOUND);
  return serializeReversal(await reverseIncomingPayment(orgId, paymentId, input, actor));
}

export async function createManual(orgId: string, raw: unknown, actor: string) {
  return serializeManualEntry(await createManualEntry(orgId, manualEntrySchema.parse(raw), actor));
}

export async function reverseJournal(orgId: string, entryId: string, raw: unknown, actor: string) {
  return serializeReversal(await reverseJournalEntry(orgId, await assertEntryOfOrg(orgId, entryId), reverseReasonSchema.parse(raw), actor));
}

// ── Perioden (nur lesen und schliessen; Wiederoeffnen und Uebergabe nur in der Oberflaeche) ──

export async function readPeriods(orgId: string, raw: unknown) {
  const { year } = periodListQuerySchema.parse(raw);
  return (await listPeriods(orgId, { year })).map(serializePeriod);
}

export async function closeAccountingPeriod(orgId: string, raw: unknown, actor: string) {
  const { year, month } = periodCloseSchema.parse(raw);
  return serializeClosePeriod(await closePeriod(orgId, year, month, actor));
}

// ── Klaerung ──

export async function readClarifications(orgId: string, raw: unknown) {
  const q = clarifyListQuerySchema.parse(raw);
  const r = await listClarifications(orgId, q);
  return { items: r.items.map(serializeClarificationItem), total: r.total, limit: q.limit, nextCursor: r.nextCursor, counts: serializeClarificationCounts(r.counts) };
}

export async function retryPostingTasks(orgId: string, raw: unknown, actor: string) {
  const sel = clarifyRetrySchema.parse(raw);
  if ("ids" in sel) {
    // Jede Id muss zur Firma gehoeren (sonst 404), nicht still uebergangen werden.
    const found = await dbInternal.postingTask.count({ where: { orgId, id: { in: sel.ids } } });
    if (found !== new Set(sel.ids).size) throw new NotFoundError(TASK_NOT_FOUND);
  }
  return serializeRetryResult(await retryTasks(orgId, clarifyRetrySchema.parse(raw), actor));
}

export async function addAccountGap(orgId: string, raw: unknown, actor: string) {
  return serializeAddedAccount(await addMissingAccount(orgId, clarifyMissingAccountSchema.parse(raw), actor));
}

export async function resolvePostingTask(orgId: string, taskId: string, raw: unknown, actor: string) {
  return serializeResolution(await resolveManually(orgId, await assertTaskOfOrg(orgId, taskId), clarifyResolveSchema.parse(raw), actor));
}

export async function dismissPostingTask(orgId: string, taskId: string, raw: unknown, actor: string) {
  return serializeDismissed(await dismissTask(orgId, await assertTaskOfOrg(orgId, taskId), clarifyDismissSchema.parse(raw), actor));
}

export async function previewIstCreditTask(orgId: string, taskId: string) {
  return serializeIstCreditPreview(await previewIstCredit(orgId, await assertTaskOfOrg(orgId, taskId)));
}

export async function confirmIstCreditTask(orgId: string, taskId: string, raw: unknown, actor: string) {
  const { digest } = istCreditConfirmSchema.parse(raw ?? {});
  const id = await assertTaskOfOrg(orgId, taskId);
  try {
    return serializeResolution(await confirmIstCredit(orgId, id, actor, digest !== undefined ? { digest } : {}));
  } catch (e) {
    // Geaenderte Planung gegenueber der Vorschau ist ein Zustandskonflikt (409), keine ungueltige Eingabe.
    if (e instanceof AccountingError && e.code === "VALIDATION" && e.details.includes("PREVIEW_CHANGED")) throw new AccountingError("TASK_STATE", ["PREVIEW_CHANGED"]);
    throw e;
  }
}

export async function bookTaskNextMonth(orgId: string, taskId: string, actor: string) {
  return serializeNextMonth(await bookInNextOpenMonth(orgId, await assertTaskOfOrg(orgId, taskId), actor));
}
