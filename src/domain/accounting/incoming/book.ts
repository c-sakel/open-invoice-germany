/**
 * Eingangsbeleg buchen und Buchung stornieren — synchron in der Transaktion des Bedieners (D1), ohne Buchungsaufgabe.
 *
 * - Sperrreihenfolge: Org-Sperre, dann Zeilensperre auf die Eingangsrechnung; Prüfen, Journalbuchung, Buchungsfelder und
 *   ChangeLog in EINER Transaktion (ein Fehler hinterlässt weder Buchung noch `bookedEntryId`, verbraucht keine Nummer).
 * - Buchen: Buchhaltung eingeschaltet, ungebucht, Belegtyp buchbar, nicht abgelehnt, keine Dublette, Kopf vollständig
 *   (Belegdatum, Brutto), Euro oder Fremdwährung mit Kurs (`fx.ts`, D4), Kontierung passend; Buchungsregel `planIncomingEntry` (Kreditor-Sammelkonto mit
 *   Lieferanten-Snapshot, D2), Buchungsdatum = Eingabe oder Belegdatum. ChangeLog `INCOMING_INVOICE`/`BOOK`.
 * - Storno: nur ohne aktive Zahlungen (`PAYMENTS_EXIST`); Generalumkehr über den Journal-Dienst (Datum ggf. in den
 *   nächsten offenen Monat verschoben, `shifted`); Buchungsfelder auf null, die Kontierung ist wieder änderbar.
 *   ChangeLog `BOOKING_REVERSED`. Eine Neubuchung erhält den Herkunftsschlüssel `INCOMING:<id>#<n>`.
 * - Bank (Ziel INCOMING_PAID, D7): `bookIncomingInvoiceWithinTx` mit Geldkonto der IBAN, Buchungstag des Umsatzes und
 *   Belegbrutto = zugeordneter Betrag (`RECEIPT_AMOUNT_MISMATCH`, in Fremdwährung mit `fxSettled` Kursdifferenz); Rücknahme über `reverseIncomingBookingWithinTx`.
 *   Direkter Storno eines Belegs mit aktiver Bankzuordnung oder Buchungsart BANK|CASH -> `BOOKED_VIA_BANK` (D6/D7).
 *   Geldkonto einer Kasse nur über das Kassenbuch (`CASH_VIA_CASHBOOK`), Konto mit IBAN nur über den Umsatz.
 * Schreiben der Buchungsfelder nur über `dbInternal` (der geschützte Client sperrt sie).
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey, berlinMidnight, berlinParts, berlinYear } from "@/lib/berlin-time";
import { smallBusinessOn } from "@/domain/accounting/tax-code/small-business";
import { appendChangeLog } from "@/domain/audit";
import { formatCentsDe } from "@/domain/audit/export-csv";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { ensureFiscalYearsWithinTx } from "@/domain/accounting/fiscal-year-auto";
import { reverseJournalEntryWithinTx, writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { berlinDay, type Taxation } from "@/domain/accounting/posting/journal-common";
import { planIncomingEntry } from "@/domain/accounting/posting/incoming";
import { incomingBookSchema, reverseReasonSchema, type IncomingBookInput, type IncomingBookingMode } from "@/schemas/accounting-incoming";
import type { Prisma } from "@/generated/prisma/client";
import { assertFxDifference, fxAccountWithinTx, fxDiff } from "./fx";
import { allocationSha256, assertIncomingId, cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "./allocation";
import {
  ACTIVE_PAYMENT_WHERE,
  ALLOCATION_SELECT,
  berlinDayOfIso,
  bookingBlockers,
  effectiveHeader,
  INCOMING_DOC_SELECT,
  INCOMING_ENTITY,
  isAccountingEnabled,
  loadIncomingCategories,
  loadSystemAccounts,
} from "./read";

const NOT_FOUND = "Eingangsrechnung nicht gefunden.";

/** Fester Hinweis: Zwischen Speichern und Buchen hat jemand anders die Kontierung ersetzt. */
export const ALLOCATION_CHANGED_HINT = "Die Kontierung wurde inzwischen an anderer Stelle geändert. Bitte die Seite neu laden und prüfen.";

export interface BookIncomingResult {
  entryId: string;
  seq: number;
  fiscalYear: number;
  originKey: string;
  bookingDate: Date;
  mode: IncomingBookingMode;
  totalCents: number;
}

export interface ReverseIncomingResult {
  reversalEntryId: string;
  seq: number;
  fiscalYear: number;
  bookingDate: Date;
  /** true, wenn das Storno-Datum wegen einer geschlossenen Periode verschoben wurde. */
  shifted: boolean;
}

/** Buchungsdatum frühestens am Belegdatum, spätestens morgen (Berliner Kalendertage), sonst BOOKING_DATE_INVALID. */
function assertBookingDate(bookingDay: Date, documentDay: Date, now: Date): void {
  const today = berlinParts(now);
  const latest = berlinMidnight(today.year, today.month, today.day + 1);
  if (bookingDay.getTime() < documentDay.getTime() || bookingDay.getTime() > latest.getTime()) throw new AccountingError("BOOKING_DATE_INVALID");
}

/** Weg eines Schreibaufrufs: direkt (Oberfläche, REST, MCP) oder über die Bankzuordnung des Umsatzes. */
export type IncomingWriteVia = "DIRECT" | "BANK";

/** Fester Hinweis: Geldkonten mit IBAN werden nur über die Zuordnung des Bankumsatzes gebucht (D4, A5). */
export const MONEY_ACCOUNT_VIA_BANK_HINT = "Konten mit IBAN werden über die Zuordnung des Bankumsatzes gebucht.";

/** Belegbuchungsarten über Bank oder Kasse (verknüpfter Beleg, D6). */
const VIA_MONEY_MODES: ReadonlySet<string> = new Set(["BANK", "CASH"]);

const ACTIVE_ASSIGNMENT_WHERE = { kind: "ASSIGN", undoneBy: { is: null } } as const satisfies Prisma.BankAssignmentWhereInput;

/** Gibt es eine aktive Bankzuordnung (ASSIGN ohne Rücknahme) mit diesen Merkmalen in der Firma? */
export async function hasActiveBankAssignment(
  tx: Prisma.TransactionClient,
  orgId: string,
  where: { incomingInvoiceId?: string; incomingPaymentId?: string; journalEntryId?: string },
): Promise<boolean> {
  const n = await tx.bankAssignment.count({ where: { orgId, ...where, ...ACTIVE_ASSIGNMENT_WHERE } });
  return n > 0;
}

/**
 * Belegbuchung über die Bank bzw. Kasse entstanden (D6/D7): Buchungsart BANK|CASH oder die aktive Belegbuchung trägt eine
 * aktive Bankzuordnung (Ziel INCOMING_PAID). Direkte Korrekturen sind dann gesperrt (`BOOKED_VIA_BANK`).
 */
export async function bookedViaMoney(tx: Prisma.TransactionClient, orgId: string, row: { bookedEntryId: string | null; bookingMode: string | null }): Promise<boolean> {
  if (row.bookingMode !== null && VIA_MONEY_MODES.has(row.bookingMode)) return true;
  return row.bookedEntryId !== null && (await hasActiveBankAssignment(tx, orgId, { journalEntryId: row.bookedEntryId }));
}

/**
 * Geldkonto für „sofort bezahlt“ und Zahlungen: im Kontenplan, nicht archiviert, Art MONEY bzw. Systemkonto Bank/Kasse
 * oder das Einlagekonto (privat bezahlt = Privateinlage, Gegenkonto der Betriebsausgabe). Das Einlagekonto gilt nur für
 * Zahlungen an den Lieferanten, nicht für Gutschriften/Erstattungen (das wäre eine Entnahme).
 * Das Konto einer Kasse läuft nur über das Kassenbuch (`CASH_VIA_CASHBOOK`, D11); ein Konto mit IBAN direkt nur über die
 * Zuordnung des Bankumsatzes (`VALIDATION` mit festem Hinweis), sonst entstünde eine Bankbuchung ohne Umsatz (A5).
 */
export async function assertMoneyAccount(tx: Prisma.TransactionClient, orgId: string, number: number, docType: string, via: IncomingWriteVia = "DIRECT"): Promise<number> {
  const acc = await tx.ledgerAccount.findUnique({
    where: { orgId_number: { orgId, number } },
    select: { kind: true, systemKey: true, archived: true, iban: true, cashBook: { select: { id: true } } },
  });
  if (!acc) throw new AccountingError("ACCOUNT_UNKNOWN");
  if (acc.archived) throw new AccountingError("ACCOUNT_ARCHIVED");
  if (acc.kind !== "MONEY" && acc.systemKey !== "BANK" && acc.systemKey !== "CASH" && !(acc.systemKey === "PRIVATE_DEPOSIT" && docType !== "CREDIT_NOTE")) throw new AccountingError("VALIDATION");
  if (acc.cashBook !== null) throw new AccountingError("CASH_VIA_CASHBOOK");
  if (via === "DIRECT" && acc.iban !== null) throw new AccountingError("VALIDATION", [MONEY_ACCOUNT_VIA_BANK_HINT]);
  if (via === "BANK" && acc.iban === null) throw new AccountingError("MONEY_ACCOUNT_MISSING");
  return number;
}

async function taxationOf(tx: Prisma.TransactionClient, orgId: string, date: Date): Promise<Taxation> {
  const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: berlinYear(date) } }, select: { taxation: true } });
  return fy?.taxation === "IST" ? "IST" : "SOLL";
}

export interface BookIncomingWithinTxOptions {
  via?: IncomingWriteVia;
  /** Bankzuordnung (D7): Belegbrutto muss dem zugeordneten Betrag entsprechen, sonst `RECEIPT_AMOUNT_MISMATCH`. */
  expectedGrossCents?: number;
  /** Beleg in Fremdwährung: `expectedGrossCents` bezahlt ihn vollständig, der Unterschied wird als Kursdifferenz gebucht. */
  fxSettled?: boolean;
  /** Nur diese gespeicherte Kontierung buchen (Prüfsumme aus `saveIncomingAllocation`), sonst `VALIDATION` mit festem Hinweis. */
  expectedAllocationSha256?: string;
}

/**
 * Kern der Belegbuchung innerhalb einer `dbInternal`-Transaktion (auch für die Bankzuordnung, Ziel INCOMING_PAID): sperrt
 * Org und Beleg selbst (in derselben Transaktion bereits gehaltene Sperren wirken nicht erneut), `input` ist validiert.
 */
export async function bookIncomingInvoiceWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  input: IncomingBookInput,
  actor: string,
  now: Date,
  opts: BookIncomingWithinTxOptions = {},
): Promise<BookIncomingResult> {
  const via = opts.via ?? "DIRECT";
  await lockOrganization(tx, orgId);
  await lockRow(tx, "IncomingInvoice", id, orgId);
  const enabled = await isAccountingEnabled(tx, orgId);
  const row = await tx.incomingInvoice.findFirst({ where: { id, orgId }, select: INCOMING_DOC_SELECT });
  if (!row) throw new NotFoundError(NOT_FOUND);
  const header = effectiveHeader(row);
  const lines = await tx.incomingAllocation.findMany({ where: { orgId, incomingInvoiceId: id }, orderBy: { lineNo: "asc" }, select: ALLOCATION_SELECT });
  const blockers = bookingBlockers(enabled, row, header, lines);
  if (blockers[0] !== undefined) throw new AccountingError(blockers[0]);
  if (header.issueDate === null || header.grossCents === null) throw new AccountingError("HEADER_MISSING");
  const paidCents = opts.expectedGrossCents ?? header.grossCents;
  if (paidCents !== header.grossCents) {
    if (opts.fxSettled !== true || header.fx === null || input.mode !== "PAID") throw new AccountingError("RECEIPT_AMOUNT_MISMATCH");
    assertFxDifference(header.grossCents, paidCents);
  }
  if (opts.expectedAllocationSha256 !== undefined && allocationSha256(lines) !== opts.expectedAllocationSha256) throw new AccountingError("VALIDATION", [ALLOCATION_CHANGED_HINT]);

  const moneyAccount = input.mode === "PAID" && input.moneyAccountNumber !== undefined ? await assertMoneyAccount(tx, orgId, input.moneyAccountNumber, row.docType, via) : null;
  const bookingDate = input.bookingDate !== undefined ? berlinDayOfIso(input.bookingDate) : undefined;
  assertBookingDate(bookingDate ?? berlinDay(header.issueDate), berlinDay(header.issueDate), now);
  const categories = await loadIncomingCategories(tx, orgId);
  const accounts = await loadSystemAccounts(tx, orgId);
  await ensureFiscalYearsWithinTx(tx, orgId, now);
  const taxation = await taxationOf(tx, orgId, bookingDate ?? berlinDay(header.issueDate));
  // Kleinunternehmer-Status des Belegjahrs (Leistungsbezug), nicht des Buchungstags.
  const smallBusiness = await smallBusinessOn(tx, orgId, header.issueDate);
  // Mehr gezahlt als verbucht ist bei der Rechnung ein Aufwand, bei der Erstattung einer Gutschrift ein Ertrag.
  const fxDifferenceCents = header.grossCents - paidCents;
  const fxPaid =
    fxDifferenceCents === 0
      ? undefined
      : { paidCents, differenceAccount: await fxAccountWithinTx(tx, orgId, fxDifferenceCents > 0 === (row.docType !== "CREDIT_NOTE") ? "GAIN" : "LOSS", actor, now) };
  const draft = planIncomingEntry({
    doc: {
      id: row.id,
      docType: row.docType,
      number: header.number,
      supplierName: header.supplierName,
      supplierContactId: row.supplierContactId,
      issueDate: header.issueDate,
      grossCents: header.grossCents,
      ...(header.fx !== null ? { originalAmount: `${formatCentsDe(header.fx.grossCents)} ${header.fx.currency}` } : {}),
    },
    ...(fxPaid !== undefined ? { fxPaid } : {}),
    lines: lines.map((l) => ({ categoryKey: l.categoryKey, netCents: l.netCents, taxCode: l.taxCode, taxCents: l.taxCents, text: l.text })),
    categories,
    accounts,
    mode: input.mode,
    moneyAccount,
    taxation,
    smallBusiness,
    ...(bookingDate !== undefined ? { bookingDate } : {}),
  });
  const res = await writeJournalEntryWithinTx(tx, orgId, draft, { actor, now });
  await tx.incomingInvoice.update({
    where: { id },
    data: { bookedEntryId: res.id, bookedAt: now, bookedBy: actor, bookingMode: input.mode },
    select: { id: true },
  });
  await appendChangeLog(tx, {
    orgId,
    entity: INCOMING_ENTITY,
    entityId: id,
    action: "BOOK",
    actor,
    at: now,
    diff: {
      entryId: res.id,
      seq: res.seq,
      fiscalYear: res.fiscalYear,
      mode: input.mode,
      bookingDate: berlinDateKey(res.bookingDate),
      totalCents: res.totalCents,
      contentSha256: res.contentSha256,
      ...(moneyAccount !== null ? { moneyAccountNumber: moneyAccount } : {}),
      ...(header.fx !== null ? { fx: fxDiff(header.fx), fxDifferenceCents } : {}),
      ...(via === "BANK" ? { via } : {}),
    },
  });
  return { entryId: res.id, seq: res.seq, fiscalYear: res.fiscalYear, originKey: res.originKey, bookingDate: res.bookingDate, mode: input.mode, totalCents: res.totalCents };
}

export async function bookIncomingInvoice(orgId: string, id: string, raw: unknown, actor: string, opts: WriteOptions & Pick<BookIncomingWithinTxOptions, "expectedAllocationSha256"> = {}): Promise<BookIncomingResult> {
  const input = parseOrValidation(() => incomingBookSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(opts);
  assertIncomingId(id);
  return withChangeLogRetry(() => dbInternal.$transaction((tx) => bookIncomingInvoiceWithinTx(tx, orgId, id, input, who, now, { expectedAllocationSha256: opts.expectedAllocationSha256 })));
}

export interface ReverseIncomingBookingWithinTxOptions {
  via?: IncomingWriteVia;
  /** Bankzuordnung: die Belegbuchung muss diese Buchung sein (sonst `ASSIGNMENT_STATE`). */
  expectedEntryId?: string | null;
}

/**
 * Kern des Belegstornos innerhalb einer `dbInternal`-Transaktion (auch für die Rücknahme einer Bankzuordnung). Direkt:
 * Beleg mit aktiver Bankzuordnung oder Buchungsart BANK|CASH -> `BOOKED_VIA_BANK` (Korrektur über die Zuordnung, D6/D7).
 */
export async function reverseIncomingBookingWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  reason: string,
  actor: string,
  now: Date,
  opts: ReverseIncomingBookingWithinTxOptions = {},
): Promise<ReverseIncomingResult> {
  const via = opts.via ?? "DIRECT";
  await lockOrganization(tx, orgId);
  await lockRow(tx, "IncomingInvoice", id, orgId);
  if (!(await isAccountingEnabled(tx, orgId))) throw new AccountingError("NOT_ENABLED");
  const row = await tx.incomingInvoice.findFirst({ where: { id, orgId }, select: { bookedEntryId: true, bookingMode: true } });
  if (!row) throw new NotFoundError(NOT_FOUND);
  if (row.bookedEntryId === null) throw new AccountingError(via === "BANK" ? "ASSIGNMENT_STATE" : "INCOMING_NOT_BOOKED");
  if (via === "DIRECT" && ((await bookedViaMoney(tx, orgId, row)) || (await hasActiveBankAssignment(tx, orgId, { incomingInvoiceId: id })))) {
    throw new AccountingError("BOOKED_VIA_BANK");
  }
  if (via === "BANK" && (row.bookingMode !== "PAID" || row.bookedEntryId !== opts.expectedEntryId)) throw new AccountingError("ASSIGNMENT_STATE");
  const active = await tx.incomingPayment.count({ where: { orgId, incomingInvoiceId: id, ...ACTIVE_PAYMENT_WHERE } });
  if (active > 0) throw new AccountingError("PAYMENTS_EXIST");

  const res = await reverseJournalEntryWithinTx(tx, orgId, row.bookedEntryId, { actor, now, reason });
  await tx.incomingInvoice.update({
    where: { id },
    data: { bookedEntryId: null, bookedAt: null, bookedBy: null, bookingMode: null },
    select: { id: true },
  });
  await appendChangeLog(tx, {
    orgId,
    entity: INCOMING_ENTITY,
    entityId: id,
    action: "BOOKING_REVERSED",
    actor,
    at: now,
    diff: {
      entryId: row.bookedEntryId,
      reversalEntryId: res.id,
      seq: res.seq,
      fiscalYear: res.fiscalYear,
      bookingDate: berlinDateKey(res.bookingDate),
      shifted: res.shifted,
      reason,
      ...(via === "BANK" ? { via } : {}),
    },
  });
  return { reversalEntryId: res.id, seq: res.seq, fiscalYear: res.fiscalYear, bookingDate: res.bookingDate, shifted: res.shifted };
}

export async function reverseIncomingBooking(orgId: string, id: string, raw: unknown, actor: string, opts: WriteOptions = {}): Promise<ReverseIncomingResult> {
  const input = parseOrValidation(() => reverseReasonSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(opts);
  assertIncomingId(id);
  return withChangeLogRetry(() => dbInternal.$transaction((tx) => reverseIncomingBookingWithinTx(tx, orgId, id, input.reason, who, now)));
}
