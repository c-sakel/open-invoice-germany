/**
 * Zahlungen zu Eingangsbelegen — synchron in der Transaktion des Bedieners (D1), ohne Buchungsaufgabe.
 *
 * - Erfassen: nur bei offen gebuchtem Beleg (Modus OPEN; sofort bezahlt oder ungebucht -> `INCOMING_NOT_BOOKED`).
 *   Offen = Kreditorzeile der Belegbuchung − Σ aktive Zahlungen (Betrag + Skonto); Betrag + Skonto > offen -> `OVERPAYMENT`.
 *   Beleg in Fremdwährung mit `fxSettled`: Die Zahlung gleicht ihn vollständig aus, der Unterschied zum offenen Betrag
 *   (höchstens 20 %) wird als Kursdifferenz gebucht und an der Zahlung gespeichert (`fxDifferenceCents`).
 *   Die Zahlungs-Id wird aus Firma + Idempotenz-Id des Aufrufers abgeleitet (`paymentIdFor`, nie der rohe Schlüssel;
 *   gleicher Schlüssel in einer anderen Firma = unabhängige Zahlung) oder vorab erzeugt (Herkunft
 *   `INCOMING_PAYMENT:<id>#0`, bei einer Wiederholung nach Kettenkonflikt dieselbe Id). Gibt es die Id schon: gleiche
 *   Daten -> bisheriges Ergebnis (`replayed`, ohne neue Buchung), andere Daten -> `IDEMPOTENCY_CONFLICT`. Dann Buchungsregel `planIncomingPayment` (Skonto mindert anteilig Aufwand und Vorsteuer, D3), Journal,
 *   `IncomingPayment` mit `journalEntryId` und ChangeLog `INCOMING_INVOICE`/`PAYMENT` — alles in EINER Transaktion.
 *   `paidAt` = Buchungsdatum (Berliner Tag), höchstens morgen (`PAYMENT_DATE_INVALID`); eine Zahlung vor dem
 *   Belegdatum (Vorkasse) ist zulässig, Skonto aber erst ab dem Buchungsdatum der Belegbuchung (`SKONTO_BEFORE_BOOKING`,
 *   sonst entstünde die Vorsteuerminderung vor der Vorsteuer). Geschlossener Monat -> `PERIOD_CLOSED` (Journal-Dienst).
 * - Gegenbuchen: nur aktive Zahlungen (Storno eines Stornos -> `REVERSAL_OF_REVERSAL`, zweites Storno ->
 *   `ALREADY_REVERSED`); Generalumkehr der Zahlungsbuchung (Datum ggf. in den nächsten offenen Monat verschoben,
 *   `shifted`), neue Zeile mit `reversesPaymentId`, gleichen Beträgen und `journalEntryId` = Storno; ChangeLog
 *   `PAYMENT_REVERSED`.
 * - Bank (Ziel INCOMING_PAYMENT): dieselben Kerne `recordIncomingPaymentWithinTx`/`reverseIncomingPaymentWithinTx` mit
 *   `via BANK` (Geldkonto der IBAN, Zahltag = Buchungstag, Zahlungs-Id = Zuordnungs-Id). Direkt: Beleg mit Buchungsart
 *   BANK|CASH oder Bank-Belegbuchung bzw. Zahlung mit aktiver Bankzuordnung -> `BOOKED_VIA_BANK` (D6/D7).
 * - Sperrreihenfolge: Org-Sperre, dann Zeilensperre auf die Eingangsrechnung. Der Status des Belegs bleibt Merker (D5).
 *   Das ChangeLog enthält Beträge und Kennungen, nie die Notiz oder Beleginhalte.
 * Schreiben nur über den Tx-Client von `dbInternal` (der geschützte Client sperrt `IncomingPayment`).
 */
import { createHash, randomUUID } from "node:crypto";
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
import { assertMoneyAccount, bookedViaMoney, hasActiveBankAssignment, type IncomingWriteVia } from "./book";
import { assertFxDifference, fxAccountWithinTx } from "./fx";
import { ACTIVE_PAYMENT_WHERE, berlinDayOfIso, effectiveHeader, INCOMING_DOC_SELECT, INCOMING_ENTITY, isAccountingEnabled, loadSystemAccounts, settledCentsOf } from "./read";

const NOT_FOUND = "Eingangsrechnung nicht gefunden.";
const PAYMENT_NOT_FOUND = "Zahlung nicht gefunden.";
const FX_ONLY_FOREIGN = "Eine Kursdifferenz gibt es nur bei Belegen in Fremdwährung.";

export interface RecordIncomingPaymentResult {
  paymentId: string;
  entryId: string;
  seq: number;
  fiscalYear: number;
  originKey: string;
  bookingDate: Date;
  amountCents: number;
  skontoCents: number;
  /** Kursdifferenz eines Belegs in Fremdwährung (> 0 weniger gezahlt als offen, < 0 mehr). */
  fxDifferenceCents: number;
  /** Offener Betrag nach dieser Zahlung (bei Wiederholung: aktueller offener Betrag). */
  openCents: number;
  /** true, wenn eine Zahlung mit derselben Idempotenz-Id und gleichen Daten schon bestand (keine neue Buchung). */
  replayed: boolean;
}

export interface ReverseIncomingPaymentResult {
  /** Id der neuen Storno-Zeile. */
  paymentId: string;
  reversedPaymentId: string;
  /** Eingangsbeleg der Zahlung (REST prüft die Zugehörigkeit zur Route). */
  incomingInvoiceId: string;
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
  if (paidDay.getTime() > berlinMidnight(today.year, today.month, today.day + 1).getTime()) throw new AccountingError("PAYMENT_DATE_INVALID");
}

/**
 * Zahlungs-Id aus Firma und Idempotenz-Id: SHA-256 über `<orgId>:<key>`, die ersten 128 Bit im UUID-Format. Deterministisch
 * je Firma, ohne Bezug zwischen Firmen (kein Orakel über fremde Zahlungen, keine Kollision über Firmen hinweg).
 */
export function paymentIdFor(orgId: string, idempotencyKey: string): string {
  const h = createHash("sha256").update(`${orgId}:${idempotencyKey}`, "utf8").digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Summe der aktiven Zahlungen (Betrag, Skonto, Kursdifferenz) eines Belegs. */
async function activeSettled(tx: Prisma.TransactionClient, orgId: string, id: string): Promise<number> {
  const active = await tx.incomingPayment.findMany({ where: { orgId, incomingInvoiceId: id, ...ACTIVE_PAYMENT_WHERE }, select: { amountCents: true, skontoCents: true, fxDifferenceCents: true } });
  return active.reduce((s, p) => s + settledCentsOf(p), 0);
}

/**
 * Wiederholung mit derselben Idempotenz-Id: gleiche Daten (Beleg, Betrag, Skonto, Zahltag, Geldkonto, Notiz) -> bisheriges
 * Ergebnis; sonst IDEMPOTENCY_CONFLICT (anderer Beleg oder andere Daten). Gesucht wird nur in der eigenen Firma. null = Id frei.
 */
async function replayPayment(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  input: IncomingPaymentInput,
  paymentId: string,
  note: string | null,
): Promise<RecordIncomingPaymentResult | null> {
  const p = await tx.incomingPayment.findFirst({
    where: { id: paymentId, orgId },
    select: {
      incomingInvoiceId: true,
      amountCents: true,
      skontoCents: true,
      fxDifferenceCents: true,
      paidAt: true,
      moneyAccountNumber: true,
      note: true,
      reversesPaymentId: true,
      journalEntry: { select: { id: true, seq: true, fiscalYear: true, originKey: true, bookingDate: true } },
    },
  });
  if (!p) return null;
  const same =
    p.incomingInvoiceId === id &&
    p.reversesPaymentId === null &&
    p.amountCents === input.amountCents &&
    p.skontoCents === input.skontoCents &&
    (p.fxDifferenceCents === 0 || input.fxSettled === true) &&
    p.moneyAccountNumber === input.moneyAccountNumber &&
    p.paidAt.getTime() === berlinDayOfIso(input.paidAt).getTime() &&
    p.note === note;
  if (!same) throw new AccountingError("IDEMPOTENCY_CONFLICT");
  const counter = await openBase(tx, orgId, id);
  return {
    paymentId,
    entryId: p.journalEntry.id,
    seq: p.journalEntry.seq,
    fiscalYear: p.journalEntry.fiscalYear,
    originKey: p.journalEntry.originKey,
    bookingDate: p.journalEntry.bookingDate,
    amountCents: p.amountCents,
    skontoCents: p.skontoCents,
    fxDifferenceCents: p.fxDifferenceCents,
    openCents: counter === null ? 0 : counter - (await activeSettled(tx, orgId, id)),
    replayed: true,
  };
}

/** Betrag der Kreditorzeile der aktiven Belegbuchung (offen gebucht), sonst null. */
async function openBase(tx: Prisma.TransactionClient, orgId: string, id: string): Promise<number | null> {
  const row = await tx.incomingInvoice.findFirst({ where: { id, orgId }, select: { bookedEntryId: true, bookingMode: true } });
  const payables = (await loadSystemAccounts(tx, orgId)).PAYABLES;
  if (!row || row.bookedEntryId === null || row.bookingMode !== "OPEN" || payables === undefined) return null;
  const line = await tx.journalLine.findFirst({ where: { orgId, entryId: row.bookedEntryId, accountNumber: payables }, select: { amountCents: true } });
  return line?.amountCents ?? null;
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
  opts: { via?: IncomingWriteVia } = {},
): Promise<RecordIncomingPaymentResult> {
  const via = opts.via ?? "DIRECT";
  await lockOrganization(tx, orgId);
  await lockRow(tx, "IncomingInvoice", id, orgId);
  if (!(await isAccountingEnabled(tx, orgId))) throw new AccountingError("NOT_ENABLED");
  const row = await tx.incomingInvoice.findFirst({ where: { id, orgId }, select: INCOMING_DOC_SELECT });
  if (!row) throw new NotFoundError(NOT_FOUND);
  const note = input.note !== undefined && input.note.length > 0 ? input.note : null;
  const replay = await replayPayment(tx, orgId, id, input, paymentId, note);
  if (replay !== null) return replay;
  // Beleg über Bank/Kasse gebucht (D6/D7): Korrektur nur über die Zuordnung.
  if (via === "DIRECT" && (await bookedViaMoney(tx, orgId, row))) throw new AccountingError("BOOKED_VIA_BANK");
  if (row.bookedEntryId === null || row.bookingMode !== "OPEN") throw new AccountingError("INCOMING_NOT_BOOKED");

  const moneyAccountNumber = await assertMoneyAccount(tx, orgId, input.moneyAccountNumber, row.docType, via);
  const paidDay = berlinDayOfIso(input.paidAt);
  assertPaidAt(paidDay, now);
  const payables = (await loadSystemAccounts(tx, orgId)).PAYABLES;
  if (payables === undefined) throw new AccountingError("ACCOUNT_UNKNOWN");

  const entry = await tx.journalEntry.findFirst({
    where: { id: row.bookedEntryId, orgId },
    select: { id: true, text: true, bookingDate: true, lines: { orderBy: { lineNo: "asc" }, select: BOOKED_LINE_SELECT } },
  });
  if (!entry) throw new AccountingError("VALIDATION");
  // Kreditorzeile fehlt (z. B. Systemkonto PAYABLES umgestellt): Zustand unstimmig, kein Bedienerfehler.
  const counter = entry.lines.find((l) => l.accountNumber === payables);
  if (counter === undefined) throw new AccountingError("VALIDATION");
  const openBefore = counter.amountCents - (await activeSettled(tx, orgId, id));
  let fxDifferenceCents = 0;
  if (input.fxSettled === true) {
    if (effectiveHeader(row).fx === null) throw new AccountingError("VALIDATION", [FX_ONLY_FOREIGN]);
    if (input.amountCents === 0 || openBefore <= 0) throw new AccountingError("OVERPAYMENT");
    assertFxDifference(openBefore, input.amountCents + input.skontoCents);
    fxDifferenceCents = openBefore - input.amountCents - input.skontoCents;
  }
  if (input.amountCents + input.skontoCents + fxDifferenceCents > openBefore) throw new AccountingError("OVERPAYMENT");
  if (input.skontoCents > 0 && paidDay.getTime() < entry.bookingDate.getTime()) throw new AccountingError("SKONTO_BEFORE_BOOKING");

  const settling = await tx.journalLine.findMany({
    where: { orgId, settlesEntryId: entry.id },
    orderBy: [{ entryId: "asc" }, { lineNo: "asc" }],
    select: BOOKED_LINE_SELECT,
  });
  // Weniger gezahlt als offen ist bei der Rechnung ein Ertrag, bei der Erstattung einer Gutschrift ein Aufwand.
  const fxDifference =
    fxDifferenceCents === 0
      ? undefined
      : { cents: fxDifferenceCents, accountNumber: await fxAccountWithinTx(tx, orgId, fxDifferenceCents > 0 === (row.docType !== "CREDIT_NOTE") ? "GAIN" : "LOSS", actor, now) };
  const draft = planIncomingPayment({
    booking: { entryId: entry.id, text: entry.text, lines: entry.lines.map(toBookedLine), settling: settling.map(toBookedLine) },
    payment: { id: paymentId, amountCents: input.amountCents, skontoCents: input.skontoCents, paidAt: paidDay, moneyAccountNumber, ...(fxDifference !== undefined ? { fxDifference } : {}) },
    docType: row.docType,
    payablesAccount: payables,
  });
  const res = await writeJournalEntryWithinTx(tx, orgId, draft, { actor, now });
  await tx.incomingPayment.create({
    data: {
      id: paymentId,
      orgId,
      incomingInvoiceId: id,
      amountCents: input.amountCents,
      skontoCents: input.skontoCents,
      fxDifferenceCents,
      paidAt: res.bookingDate,
      moneyAccountNumber,
      journalEntryId: res.id,
      note,
      createdBy: actor,
    },
    select: { id: true },
  });
  const openCents = openBefore - input.amountCents - input.skontoCents - fxDifferenceCents;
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
      ...(fxDifferenceCents !== 0 ? { fxDifferenceCents } : {}),
      ...(via === "BANK" ? { via } : {}),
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
    fxDifferenceCents,
    openCents,
    replayed: false,
  };
}

/** Zahlung zu einem offen gebuchten Eingangsbeleg erfassen (Betrag, Skonto, Zahltag, Geldkonto, Notiz, Idempotenz-Id). */
export async function recordIncomingPayment(orgId: string, id: string, raw: unknown, actor: string, opts: WriteOptions = {}): Promise<RecordIncomingPaymentResult> {
  const input = parseOrValidation(() => incomingPaymentSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(opts);
  assertIncomingId(id);
  // Idempotenz-Id des Aufrufers oder vorab erzeugt: Herkunftsschlüssel der Zahlungsbuchung; eine Wiederholung nach
  // Kettenkonflikt nutzt dieselbe Id.
  const paymentId = input.idempotencyKey !== undefined ? paymentIdFor(orgId, input.idempotencyKey) : randomUUID();
  return withChangeLogRetry(() => dbInternal.$transaction((tx) => recordIncomingPaymentWithinTx(tx, orgId, id, input, who, now, paymentId)));
}

/**
 * Kern der Zahlungsgegenbuchung innerhalb einer `dbInternal`-Transaktion (auch für die Rücknahme einer Bankzuordnung).
 * Direkt: Zahlung mit aktiver Bankzuordnung -> `BOOKED_VIA_BANK` (Korrektur über die Zuordnung, D7).
 */
export async function reverseIncomingPaymentWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  paymentId: string,
  reason: string,
  actor: string,
  now: Date,
  opts: { via?: IncomingWriteVia } = {},
): Promise<ReverseIncomingPaymentResult> {
  const via = opts.via ?? "DIRECT";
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
      fxDifferenceCents: true,
      moneyAccountNumber: true,
      journalEntryId: true,
      reversesPaymentId: true,
      reversedBy: { select: { id: true } },
    },
  });
  if (!p) throw new NotFoundError(PAYMENT_NOT_FOUND);
  if (p.reversesPaymentId !== null) throw new AccountingError("REVERSAL_OF_REVERSAL");
  if (p.reversedBy !== null) throw new AccountingError("ALREADY_REVERSED");
  if (via === "DIRECT" && (await hasActiveBankAssignment(tx, orgId, { incomingPaymentId: paymentId }))) throw new AccountingError("BOOKED_VIA_BANK");

  const res = await reverseJournalEntryWithinTx(tx, orgId, p.journalEntryId, { actor, now, reason });
  const created = await tx.incomingPayment.create({
    data: {
      orgId,
      incomingInvoiceId: p.incomingInvoiceId,
      amountCents: p.amountCents,
      skontoCents: p.skontoCents,
      fxDifferenceCents: p.fxDifferenceCents,
      paidAt: res.bookingDate,
      moneyAccountNumber: p.moneyAccountNumber,
      reversesPaymentId: paymentId,
      journalEntryId: res.id,
      createdBy: actor,
    },
    select: { id: true },
  });
  await appendChangeLog(tx, {
    orgId,
    entity: INCOMING_ENTITY,
    entityId: p.incomingInvoiceId,
    action: "PAYMENT_REVERSED",
    actor,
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
      ...(p.fxDifferenceCents !== 0 ? { fxDifferenceCents: p.fxDifferenceCents } : {}),
      bookingDate: berlinDateKey(res.bookingDate),
      shifted: res.shifted,
      reason,
      ...(via === "BANK" ? { via } : {}),
    },
  });
  return { paymentId: created.id, reversedPaymentId: paymentId, incomingInvoiceId: p.incomingInvoiceId, reversalEntryId: res.id, seq: res.seq, fiscalYear: res.fiscalYear, bookingDate: res.bookingDate, shifted: res.shifted };
}

/** Aktive Zahlung gegenbuchen (Generalumkehr, neue Storno-Zeile). */
export async function reverseIncomingPayment(orgId: string, paymentId: string, raw: unknown, actor: string, opts: WriteOptions = {}): Promise<ReverseIncomingPaymentResult> {
  const input = parseOrValidation(() => reverseReasonSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(opts);
  if (typeof paymentId !== "string" || paymentId.length === 0 || paymentId.length > 64) throw new NotFoundError(PAYMENT_NOT_FOUND);
  return withChangeLogRetry(() => dbInternal.$transaction((tx) => reverseIncomingPaymentWithinTx(tx, orgId, paymentId, input.reason, who, now)));
}
