/**
 * Ein Beleg, ein Knopf: Angaben speichern, Auffaelligkeiten pruefen, kontieren und buchen in einem Aufruf (`bookReceiptCore`),
 * Vorschau waehrend der Eingabe (`previewReceiptCore`) und die Ruecknahme direkt danach (`undoReceiptBookingCore`).
 * Gebucht wird nur ueber die vorhandenen Dienste. Ohne bestaetigte Auffaelligkeiten bucht der Kern nicht, er nennt sie nur;
 * bereits gespeicherte Angaben bleiben dabei stehen.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { formatCents } from "@/lib/money";
import { undoBankAssignment } from "@/domain/accounting/bank/assign";
import { bookingConcerns, type BookingConcern } from "@/domain/accounting/incoming/concerns";
import { effectiveHeader, getIncomingAccounting, INCOMING_DOC_SELECT } from "@/domain/accounting/incoming/read";
import { updateIncomingInvoice } from "@/domain/incoming/update";
import { allocationSaveSchema, incomingBookSchema } from "@/schemas/accounting-incoming";
import { receiptPaymentSchema } from "@/schemas/bank-accounting";
import { incomingManualSchema } from "@/schemas/incoming";
import {
  bookWithPaymentCore,
  failure,
  idSchema,
  loadIncomingPanelCore,
  loadReceiptPaymentsCore,
  reverseBookingCore,
  saveAllocationCore,
  saveAndBookCore,
  type BookDto,
  type CoreOptions,
  type IncomingPanelDto,
  type ReceiptPaymentsDto,
  type UiResult,
} from "./incoming-accounting-core";

const headerInput = {
  /** Angaben zum Beleg (nur Belege ohne E-Rechnung); fehlt = unveraendert. */
  manual: incomingManualSchema.optional(),
  extractionId: z.string().min(1).max(64).optional(),
};

export const saveReceiptSchema = z.object({ ...headerInput, allocation: allocationSaveSchema.optional() });
/** `manual` prueft der Server (Maske im Browser, Schema hier). */
export type SaveReceiptInput = Omit<z.input<typeof saveReceiptSchema>, "manual"> & { manual?: unknown };

export const bookReceiptSchema = z.object({
  ...headerInput,
  allocation: allocationSaveSchema,
  /** Zahlweg ohne Bankzahlung; mit `payment` ohne Wirkung. */
  booking: incomingBookSchema,
  payment: receiptPaymentSchema.omit({ allocation: true }).optional(),
  /** Bereits bestaetigte Auffaelligkeiten. */
  confirmed: z.array(z.string().max(40)).max(20).default([]),
  /** Bankzahlungen, die das Formular schon zeigt: Nur nach einer neuen wird gefragt. */
  knownPayments: z.array(z.string().max(64)).max(20).default([]),
});
export type BookReceiptInput = Omit<z.input<typeof bookReceiptSchema>, "manual"> & { manual?: unknown };

export type BookReceiptResult =
  | { ok: true; data: BookDto }
  /** `saved`: Die Kontierung steht schon. `concerns`: erst nach Bestaetigung buchen. */
  | { ok: false; error: string; saved: boolean; concerns?: undefined }
  | { ok: false; concerns: BookingConcern[]; payments: ReceiptPaymentsDto | null };

const HEADER_SAVED = "Die Angaben zum Beleg sind gespeichert.";

async function saveHeader(orgId: string, actor: string, id: string, input: { manual?: unknown; extractionId?: string | undefined }, opts: CoreOptions): Promise<void> {
  if (input.manual === undefined) return;
  await updateIncomingInvoice(orgId, id, { manual: input.manual, ...(input.extractionId !== undefined ? { extractionId: input.extractionId } : {}) }, actor, opts.now ?? new Date());
}

/** Nur speichern: Angaben und, soweit vollstaendig, die Kontierung. */
export async function saveReceiptCore(orgId: string, actor: string, id: unknown, raw: unknown, opts: CoreOptions = {}): Promise<UiResult<{ allocated: boolean }>> {
  try {
    const incomingId = idSchema.parse(id);
    const input = saveReceiptSchema.parse(raw);
    await saveHeader(orgId, actor, incomingId, input, opts);
    if (input.allocation === undefined) return { ok: true, data: { allocated: false } };
    const r = await saveAllocationCore(orgId, actor, incomingId, input.allocation, opts);
    return r.ok ? { ok: true, data: { allocated: true } } : { ok: false, error: input.manual === undefined ? r.error : `${r.error} ${HEADER_SAVED}` };
  } catch (e) {
    return failure(e, "Speichern");
  }
}

export async function bookReceiptCore(orgId: string, actor: string, id: unknown, raw: unknown, opts: CoreOptions = {}): Promise<BookReceiptResult> {
  let headerSaved = false;
  try {
    const incomingId = idSchema.parse(id);
    const input = bookReceiptSchema.parse(raw);
    await saveHeader(orgId, actor, incomingId, input, opts);
    headerSaved = input.manual !== undefined;

    const concerns = await bookingConcerns(orgId, incomingId, { lines: input.allocation.lines, withPayment: input.payment !== undefined }, opts.now);
    let payments: ReceiptPaymentsDto | null = null;
    if (input.payment === undefined) {
      const panel = await loadIncomingPanelCore(orgId, incomingId, opts);
      payments = panel === null ? null : await loadReceiptPaymentsCore(orgId, panel.view);
      if (payments?.matches.some((m) => m.strong && !input.knownPayments.includes(m.transactionId))) concerns.push({ code: "PAYMENT_FOUND" });
    }
    if (concerns.some((c) => !input.confirmed.includes(c.code))) return { ok: false, concerns, payments };

    const r: BookReceiptResult = input.payment
      ? await bookWithPaymentCore(orgId, actor, incomingId, { ...input.payment, allocation: input.allocation }, opts).then((x) => (x.ok ? x : { ...x, saved: false }))
      : await saveAndBookCore(orgId, actor, incomingId, input.allocation, input.booking, opts);
    if (r.ok || r.concerns !== undefined || r.saved || !headerSaved) return r;
    return { ...r, error: `${r.error} ${HEADER_SAVED}` };
  } catch (e) {
    const { error } = failure(e, "Buchen");
    return { ok: false, error: headerSaved ? `${error} ${HEADER_SAVED} Gebucht wurde nichts.` : error, saved: false };
  }
}

export interface ReceiptPreviewDto {
  dto: IncomingPanelDto;
  payments: ReceiptPaymentsDto;
}

/** Vorschlag und passende Bankzahlungen zu Angaben, die noch im Formular stehen; gespeichert wird nichts. */
export async function previewReceiptCore(orgId: string, id: unknown, manual: unknown, wantedPayment?: unknown): Promise<UiResult<ReceiptPreviewDto | null>> {
  try {
    const incomingId = idSchema.parse(id);
    const assumeManualJson = JSON.stringify(incomingManualSchema.parse(manual));
    const dto = await loadIncomingPanelCore(orgId, incomingId, { assumeManualJson });
    if (dto === null || dto.view.booking !== null) return { ok: true, data: null };
    return { ok: true, data: { dto, payments: await loadReceiptPaymentsCore(orgId, dto.view, typeof wantedPayment === "string" ? wantedPayment : undefined, assumeManualJson) } };
  } catch (e) {
    return failure(e, "Vorschau");
  }
}

/** Kurzfassung einer gerade geschriebenen Buchung fuer die Meldung auf dem naechsten Beleg. */
export interface BookedNoticeDto {
  id: string;
  label: string;
  seq: number;
  fiscalYear: number;
  linked: boolean;
}

/** Null, wenn der Beleg der Firma nicht (mehr) gebucht ist. */
export async function loadBookedNotice(orgId: string, id: unknown): Promise<BookedNoticeDto | null> {
  if (typeof id !== "string" || id === "" || id.length > 64) return null;
  const row = await dbInternal.incomingInvoice.findFirst({ where: { id, orgId }, select: { ...INCOMING_DOC_SELECT, bookedEntry: { select: { seq: true, fiscalYear: true } } } });
  if (!row?.bookedEntry) return null;
  const h = effectiveHeader(row);
  return {
    id: row.id,
    label: [h.supplierName, h.grossCents === null ? null : formatCents(h.grossCents)].filter(Boolean).join(", "),
    ...row.bookedEntry,
    linked: (await activeAssignment(orgId, row.id)) !== null,
  };
}

const activeAssignment = (orgId: string, incomingInvoiceId: string) =>
  dbInternal.bankAssignment.findFirst({ where: { orgId, incomingInvoiceId, kind: "ASSIGN", undoneBy: { is: null } }, select: { id: true, transactionId: true, target: true } });

const UNDO_REASON = "Direkt nach dem Buchen zurückgenommen";

/** „Rueckgaengig“: Storno der Buchung; ist sie mit einer Bankzahlung verknuepft, wird deren Zuordnung samt Buchung zurueckgenommen. */
export async function undoReceiptBookingCore(orgId: string, actor: string, id: unknown, opts: CoreOptions = {}): Promise<UiResult<null>> {
  try {
    const incomingId = idSchema.parse(id);
    const view = await getIncomingAccounting(orgId, incomingId);
    const link = view.reverseBlockers.includes("BOOKED_VIA_BANK") ? await activeAssignment(orgId, incomingId) : null;
    if (link?.target === "INCOMING_PAID") {
      await undoBankAssignment(orgId, link.transactionId, { assignmentId: link.id, reason: UNDO_REASON, idempotencyKey: randomUUID() }, actor, opts.now ? { now: opts.now } : {});
      return { ok: true, data: null };
    }
    const r = await reverseBookingCore(orgId, actor, incomingId, { reason: UNDO_REASON }, opts);
    return r.ok ? { ok: true, data: null } : r;
  } catch (e) {
    return failure(e, "Rücknahme");
  }
}
