/**
 * Zahlungen zu Eingangsbelegen — synchron in der Transaktion des Bedieners (D1), ohne Buchungsaufgabe.
 *
 * - Erfassen: nur bei offen gebuchtem Beleg (Modus OPEN; sofort bezahlt oder ungebucht -> `INCOMING_NOT_BOOKED`).
 *   Offen = Kreditorzeile der Belegbuchung − Σ aktive Zahlungen (Betrag + Skonto); Betrag + Skonto > offen -> `OVERPAYMENT`.
 *   Die Zahlungs-Id wird vorab erzeugt (Herkunft `INCOMING_PAYMENT:<id>#0`, bei einer Wiederholung nach Kettenkonflikt
 *   dieselbe Id), dann Buchungsregel `planIncomingPayment` (Skonto mindert anteilig Aufwand und Vorsteuer, D3), Journal,
 *   `IncomingPayment` mit `journalEntryId` und ChangeLog `INCOMING_INVOICE`/`PAYMENT` — alles in EINER Transaktion.
 *   `paidAt` = Buchungsdatum (Berliner Tag), höchstens morgen (`BOOKING_DATE_INVALID`); eine Zahlung vor dem
 *   Belegdatum (Vorkasse) ist zulässig. Geschlossener Monat -> `PERIOD_CLOSED` (Journal-Dienst).
 * - Gegenbuchen: nur aktive Zahlungen (Storno eines Stornos -> `REVERSAL_OF_REVERSAL`, zweites Storno ->
 *   `ALREADY_REVERSED`); Generalumkehr der Zahlungsbuchung (Datum ggf. in den nächsten offenen Monat verschoben,
 *   `shifted`), neue Zeile mit `reversesPaymentId`, gleichen Beträgen und `journalEntryId` = Storno; ChangeLog
 *   `PAYMENT_REVERSED`.
 * - Sperrreihenfolge: Org-Sperre, dann Zeilensperre auf die Eingangsrechnung. Der Status des Belegs bleibt Merker (D5).
 *   Das ChangeLog enthält Beträge und Kennungen, nie die Notiz oder Beleginhalte.
 * Schreiben nur über den Tx-Client von `dbInternal` (der geschützte Client sperrt `IncomingPayment`).
 */
import { randomUUID } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey, berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { reverseJournalEntryWithinTx, writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { planIncomingPayment, type IncomingBookedLine } from "@/domain/accounting/posting/incoming-payment";
import { incomingPaymentSchema, reverseReasonSchema, type IncomingPaymentInput } from "@/schemas/accounting-incoming";
import type { Prisma } from "@/generated/prisma/client";
import { assertIncomingId, cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "./allocation";
import { assertMoneyAccount } from "./book";
import { ACTIVE_PAYMENT_WHERE, berlinDayOfIso, INCOMING_ENTITY, isAccountingEnabled, loadSystemAccounts } from "./read";

const NOT_FOUND = "Eingangsrechnung nicht gefunden.";
const PAYMENT_NOT_FOUND = "Zahlung nicht gefunden.";

export interface RecordIncomingPaymentResult {
  paymentId: string;
  entryId: string;
  seq: number;
  fiscalYear: number;
  originKey: string;
  bookingDate: Date;
  amountCents: number;
  skontoCents: number;
  /** Offener Betrag nach dieser Zahlung. */
  openCents: number;
}

export interface ReverseIncomingPaymentResult {
  /** Id der neuen Storno-Zeile. */
  paymentId: string;
  reversedPaymentId: string;
  reversalEntryId: string;
  seq: number;
  fiscalYear: number;
  bookingDate: Date;
  /** true, wenn das Storno-Datum wegen einer geschlossenen Periode verschoben wurde. */
  shifted: boolean;
}

const BOOKED_LINE_SELECT = {
  accountNumber: true,
  side: true,
  amountCents: true,
  taxCode: true,
  vatKz: true,
  vatBaseCents: true,
  categoryKey: true,
  deductibleBasisPoints: true,
  customerId: true,
} as const satisfies Prisma.JournalLineSelect;
type BookedLineRow = Prisma.JournalLineGetPayload<{ select: typeof BOOKED_LINE_SELECT }>;

function toBookedLine(l: BookedLineRow): IncomingBookedLine {
  if (l.side !== "D" && l.side !== "C") throw new AccountingError("VALIDATION");
  return { ...l, side: l.side };
}

/** Zahltag höchstens morgen (Berliner Kalendertag). */
function assertPaidAt(paidDay: Date, now: Date): void {
  const today = berlinParts(now);
  if (paidDay.getTime() > berlinMidnight(today.year, today.month, today.day + 1).getTime()) throw new AccountingError("BOOKING_DATE_INVALID");
}

/**
 * Kern der Zahlungserfassung innerhalb einer `dbInternal`-Transaktion (auch für die Bankzuordnung): sperrt Org und
 * Beleg selbst, `input` ist bereits validiert, `paymentId` vorab erzeugt.
 */
export async function recordIncomingPaymentWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  input: IncomingPaymentInput,
  actor: string,
  now: Date,
  paymentId: string,
): Promise<RecordIncomingPaymentResult> {
  await lockOrganization(tx, orgId);
  await lockRow(tx, "IncomingInvoice", id, orgId);
  if (!(await isAccountingEnabled(tx, orgId))) throw new AccountingError("NOT_ENABLED");
  const row = await tx.incomingInvoice.findFirst({ where: { id, orgId }, select: { docType: true, bookedEntryId: true, bookingMode: true } });
  if (!row) throw new NotFoundError(NOT_FOUND);
  if (row.bookedEntryId === null || row.bookingMode !== "OPEN") throw new AccountingError("INCOMING_NOT_BOOKED");

  const moneyAccountNumber = await assertMoneyAccount(tx, orgId, input.moneyAccountNumber);
  const paidDay = berlinDayOfIso(input.paidAt);
  assertPaidAt(paidDay, now);
  const payables = (await loadSystemAccounts(tx, orgId)).PAYABLES;
  if (payables === undefined) throw new AccountingError("ACCOUNT_UNKNOWN");

  const entry = await tx.journalEntry.findFirst({
    where: { id: row.bookedEntryId, orgId },
    select: { id: true, text: true, lines: { orderBy: { lineNo: "asc" }, select: BOOKED_LINE_SELECT } },
  });
  if (!entry) throw new AccountingError("VALIDATION");
  const counter = entry.lines.find((l) => l.accountNumber === payables);
  if (counter === undefined) throw new AccountingError("INCOMING_NOT_BOOKED");
  const active = await tx.incomingPayment.findMany({ where: { orgId, incomingInvoiceId: id, ...ACTIVE_PAYMENT_WHERE }, select: { amountCents: true, skontoCents: true } });
  const openBefore = counter.amountCents - active.reduce((s, p) => s + p.amountCents + p.skontoCents, 0);
  if (input.amountCents + input.skontoCents > openBefore) throw new AccountingError("OVERPAYMENT");

  const settling = await tx.journalLine.findMany({
    where: { orgId, settlesEntryId: entry.id },
    orderBy: [{ entryId: "asc" }, { lineNo: "asc" }],
    select: BOOKED_LINE_SELECT,
  });
  const draft = planIncomingPayment({
    booking: { entryId: entry.id, text: entry.text, lines: entry.lines.map(toBookedLine), settling: settling.map(toBookedLine) },
    payment: { id: paymentId, amountCents: input.amountCents, skontoCents: input.skontoCents, paidAt: paidDay, moneyAccountNumber },
    docType: row.docType,
    payablesAccount: payables,
  });
  const res = await writeJournalEntryWithinTx(tx, orgId, draft, { actor, now });
  const note = input.note !== undefined && input.note.length > 0 ? input.note : null;
  await tx.incomingPayment.create({
    data: {
      id: paymentId,
      orgId,
      incomingInvoiceId: id,
      amountCents: input.amountCents,
      skontoCents: input.skontoCents,
      paidAt: res.bookingDate,
      moneyAccountNumber,
      journalEntryId: res.id,
      note,
      createdBy: actor,
    },
    select: { id: true },
  });
  const openCents = openBefore - input.amountCents - input.skontoCents;
  await appendChangeLog(tx, {
    orgId,
    entity: INCOMING_ENTITY,
    entityId: id,
    action: "PAYMENT",
    actor,
    at: now,
    diff: {
      paymentId,
      entryId: res.id,
      seq: res.seq,
      fiscalYear: res.fiscalYear,
      amountCents: input.amountCents,
      skontoCents: input.skontoCents,
      paidAt: berlinDateKey(res.bookingDate),
      moneyAccountNumber,
      openCents,
    },
  });
  return {
    paymentId,
    entryId: res.id,
    seq: res.seq,
    fiscalYear: res.fiscalYear,
    originKey: res.originKey,
    bookingDate: res.bookingDate,
    amountCents: input.amountCents,
    skontoCents: input.skontoCents,
    openCents,
  };
}

/** Zahlung zu einem offen gebuchten Eingangsbeleg erfassen (Betrag, Skonto, Zahltag, Geldkonto, Notiz). */
export async function recordIncomingPayment(orgId: string, id: string, raw: unknown, actor: string, opts: WriteOptions = {}): Promise<RecordIncomingPaymentResult> {
  const input = parseOrValidation(() => incomingPaymentSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(opts);
  assertIncomingId(id);
  // Vorab erzeugt: Herkunftsschlüssel der Zahlungsbuchung; eine Wiederholung nach Kettenkonflikt nutzt dieselbe Id.
  const paymentId = randomUUID();
  return withChangeLogRetry(() => dbInternal.$transaction((tx) => recordIncomingPaymentWithinTx(tx, orgId, id, input, who, now, paymentId)));
}

/** Aktive Zahlung gegenbuchen (Generalumkehr, neue Storno-Zeile). */
export async function reverseIncomingPayment(orgId: string, paymentId: string, raw: unknown, actor: string, opts: WriteOptions = {}): Promise<ReverseIncomingPaymentResult> {
  const input = parseOrValidation(() => reverseReasonSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(opts);
  if (typeof paymentId !== "string" || paymentId.length === 0 || paymentId.length > 64) throw new NotFoundError(PAYMENT_NOT_FOUND);

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      if (!(await isAccountingEnabled(tx, orgId))) throw new AccountingError("NOT_ENABLED");
      const ref = await tx.incomingPayment.findFirst({ where: { id: paymentId, orgId }, select: { incomingInvoiceId: true } });
      if (!ref) throw new NotFoundError(PAYMENT_NOT_FOUND);
      await lockRow(tx, "IncomingInvoice", ref.incomingInvoiceId, orgId);
      // Nach der Zeilensperre neu lesen (ein paralleles Storno ist dann sichtbar).
      const p = await tx.incomingPayment.findFirst({
        where: { id: paymentId, orgId },
        select: {
          incomingInvoiceId: true,
          amountCents: true,
          skontoCents: true,
          moneyAccountNumber: true,
          journalEntryId: true,
          reversesPaymentId: true,
          reversedBy: { select: { id: true } },
        },
      });
      if (!p) throw new NotFoundError(PAYMENT_NOT_FOUND);
      if (p.reversesPaymentId !== null) throw new AccountingError("REVERSAL_OF_REVERSAL");
      if (p.reversedBy !== null) throw new AccountingError("ALREADY_REVERSED");

      const res = await reverseJournalEntryWithinTx(tx, orgId, p.journalEntryId, { actor: who, now, reason: input.reason });
      const created = await tx.incomingPayment.create({
        data: {
          orgId,
          incomingInvoiceId: p.incomingInvoiceId,
          amountCents: p.amountCents,
          skontoCents: p.skontoCents,
          paidAt: res.bookingDate,
          moneyAccountNumber: p.moneyAccountNumber,
          reversesPaymentId: paymentId,
          journalEntryId: res.id,
          createdBy: who,
        },
        select: { id: true },
      });
      await appendChangeLog(tx, {
        orgId,
        entity: INCOMING_ENTITY,
        entityId: p.incomingInvoiceId,
        action: "PAYMENT_REVERSED",
        actor: who,
        at: now,
        diff: {
          paymentId,
          reversalPaymentId: created.id,
          entryId: p.journalEntryId,
          reversalEntryId: res.id,
          seq: res.seq,
          fiscalYear: res.fiscalYear,
          amountCents: p.amountCents,
          skontoCents: p.skontoCents,
          bookingDate: berlinDateKey(res.bookingDate),
          shifted: res.shifted,
          reason: input.reason,
        },
      });
      return { paymentId: created.id, reversedPaymentId: paymentId, reversalEntryId: res.id, seq: res.seq, fiscalYear: res.fiscalYear, bookingDate: res.bookingDate, shifted: res.shifted };
    }),
  );
}
