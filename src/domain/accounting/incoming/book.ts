/**
 * Eingangsbeleg buchen und Buchung stornieren — synchron in der Transaktion des Bedieners (D1), ohne Buchungsaufgabe.
 *
 * - Sperrreihenfolge: Org-Sperre, dann Zeilensperre auf die Eingangsrechnung; Prüfen, Journalbuchung, Buchungsfelder und
 *   ChangeLog in EINER Transaktion (ein Fehler hinterlässt weder Buchung noch `bookedEntryId`, verbraucht keine Nummer).
 * - Buchen: Buchhaltung eingeschaltet, ungebucht, Belegtyp buchbar, nicht abgelehnt, keine Dublette, Kopf vollständig
 *   (Belegdatum, Brutto), Euro (D4), Kontierung passend; Buchungsregel `planIncomingEntry` (Kreditor-Sammelkonto mit
 *   Lieferanten-Snapshot, D2), Buchungsdatum = Eingabe oder Belegdatum. ChangeLog `INCOMING_INVOICE`/`BOOK`.
 * - Storno: nur ohne aktive Zahlungen (`PAYMENTS_EXIST`); Generalumkehr über den Journal-Dienst (Datum ggf. in den
 *   nächsten offenen Monat verschoben, `shifted`); Buchungsfelder auf null, die Kontierung ist wieder änderbar.
 *   ChangeLog `BOOKING_REVERSED`. Eine Neubuchung erhält den Herkunftsschlüssel `INCOMING:<id>#<n>`.
 * Schreiben der Buchungsfelder nur über `dbInternal` (der geschützte Client sperrt sie).
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey, berlinMidnight, berlinParts, berlinYear } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { reverseJournalEntryWithinTx, writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { berlinDay, type Taxation } from "@/domain/accounting/posting/journal-common";
import { planIncomingEntry } from "@/domain/accounting/posting/incoming";
import { incomingBookSchema, reverseReasonSchema, type IncomingBookingMode } from "@/schemas/accounting-incoming";
import type { Prisma } from "@/generated/prisma/client";
import { assertIncomingId, cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "./allocation";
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

/**
 * Geldkonto für „sofort bezahlt“ und Zahlungen: im Kontenplan, nicht archiviert, Art MONEY bzw. Systemkonto Bank/Kasse
 * oder das Einlagekonto (privat bezahlt = Privateinlage, Gegenkonto der Betriebsausgabe). Das Einlagekonto gilt nur für
 * Zahlungen an den Lieferanten, nicht für Gutschriften/Erstattungen (das wäre eine Entnahme).
 */
export async function assertMoneyAccount(tx: Prisma.TransactionClient, orgId: string, number: number, docType: string): Promise<number> {
  const acc = await tx.ledgerAccount.findUnique({ where: { orgId_number: { orgId, number } }, select: { kind: true, systemKey: true, archived: true } });
  if (!acc) throw new AccountingError("ACCOUNT_UNKNOWN");
  if (acc.archived) throw new AccountingError("ACCOUNT_ARCHIVED");
  if (acc.kind !== "MONEY" && acc.systemKey !== "BANK" && acc.systemKey !== "CASH" && !(acc.systemKey === "PRIVATE_DEPOSIT" && docType !== "CREDIT_NOTE")) throw new AccountingError("VALIDATION");
  return number;
}

async function taxationOf(tx: Prisma.TransactionClient, orgId: string, date: Date): Promise<Taxation> {
  const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: berlinYear(date) } }, select: { taxation: true } });
  return fy?.taxation === "IST" ? "IST" : "SOLL";
}

export async function bookIncomingInvoice(orgId: string, id: string, raw: unknown, actor: string, opts: WriteOptions = {}): Promise<BookIncomingResult> {
  const input = parseOrValidation(() => incomingBookSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(opts);
  assertIncomingId(id);

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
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

      const moneyAccount = input.mode === "PAID" && input.moneyAccountNumber !== undefined ? await assertMoneyAccount(tx, orgId, input.moneyAccountNumber, row.docType) : null;
      const bookingDate = input.bookingDate !== undefined ? berlinDayOfIso(input.bookingDate) : undefined;
      assertBookingDate(bookingDate ?? berlinDay(header.issueDate), berlinDay(header.issueDate), now);
      const categories = await loadIncomingCategories(tx, orgId);
      const accounts = await loadSystemAccounts(tx, orgId);
      const taxation = await taxationOf(tx, orgId, bookingDate ?? berlinDay(header.issueDate));
      const draft = planIncomingEntry({
        doc: {
          id: row.id,
          docType: row.docType,
          number: header.number,
          supplierName: header.supplierName,
          supplierContactId: row.supplierContactId,
          issueDate: header.issueDate,
          grossCents: header.grossCents,
        },
        lines: lines.map((l) => ({ categoryKey: l.categoryKey, netCents: l.netCents, taxCode: l.taxCode, taxCents: l.taxCents, text: l.text })),
        categories,
        accounts,
        mode: input.mode,
        moneyAccount,
        taxation,
        ...(bookingDate !== undefined ? { bookingDate } : {}),
      });
      const res = await writeJournalEntryWithinTx(tx, orgId, draft, { actor: who, now });
      await tx.incomingInvoice.update({
        where: { id },
        data: { bookedEntryId: res.id, bookedAt: now, bookedBy: who, bookingMode: input.mode },
        select: { id: true },
      });
      await appendChangeLog(tx, {
        orgId,
        entity: INCOMING_ENTITY,
        entityId: id,
        action: "BOOK",
        actor: who,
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
        },
      });
      return { entryId: res.id, seq: res.seq, fiscalYear: res.fiscalYear, originKey: res.originKey, bookingDate: res.bookingDate, mode: input.mode, totalCents: res.totalCents };
    }),
  );
}

export async function reverseIncomingBooking(orgId: string, id: string, raw: unknown, actor: string, opts: WriteOptions = {}): Promise<ReverseIncomingResult> {
  const input = parseOrValidation(() => reverseReasonSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(opts);
  assertIncomingId(id);

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await lockRow(tx, "IncomingInvoice", id, orgId);
      if (!(await isAccountingEnabled(tx, orgId))) throw new AccountingError("NOT_ENABLED");
      const row = await tx.incomingInvoice.findFirst({ where: { id, orgId }, select: { bookedEntryId: true } });
      if (!row) throw new NotFoundError(NOT_FOUND);
      if (row.bookedEntryId === null) throw new AccountingError("INCOMING_NOT_BOOKED");
      const active = await tx.incomingPayment.count({ where: { orgId, incomingInvoiceId: id, ...ACTIVE_PAYMENT_WHERE } });
      if (active > 0) throw new AccountingError("PAYMENTS_EXIST");

      const res = await reverseJournalEntryWithinTx(tx, orgId, row.bookedEntryId, { actor: who, now, reason: input.reason });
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
        actor: who,
        at: now,
        diff: {
          entryId: row.bookedEntryId,
          reversalEntryId: res.id,
          seq: res.seq,
          fiscalYear: res.fiscalYear,
          bookingDate: berlinDateKey(res.bookingDate),
          shifted: res.shifted,
          reason: input.reason,
        },
      });
      return { reversalEntryId: res.id, seq: res.seq, fiscalYear: res.fiscalYear, bookingDate: res.bookingDate, shifted: res.shifted };
    }),
  );
}
