/**
 * Kassenbucheinträge (Schreibpfad, GoBD, § 146 AO): Einnahme/Ausgabe, Storno durch Gegeneintrag.
 *
 * `addCashEntry` (Ketten-Retry, eine Transaktion, Sperrreihenfolge Org -> Kassenbuch -> Beleg): Buchhaltung eingeschaltet,
 * Kassenbuch der Firma (sonst 404) und nicht archiviert, Tag höchstens heute (Berlin) und buchbar; Kategorie nach D8
 * (`planCashEntry`, Herkunft `CASH`); der Bestand (Journalsaldo des Kassenkontos) darf ab dem Eintragstag an keinem Tag
 * negativ werden (`CASH_NEGATIVE`, auch bei Rückdatierung). Die laufende Nummer ist max + 1 je Kassenbuch und
 * lückenlos (ein abgelehnter Versuch rollt zurück). Ein optionaler Beleg (D6) wird mit der Buchung verknüpft
 * (`bookedEntryId`, `bookingMode CASH`, Brutto = Betrag). Idempotenz: die Id des Eintrags ist SHA-256 über
 * `<Firma>:<Schlüssel>`; gleicher Inhalt -> `replayed`, abweichend -> `IDEMPOTENCY_CONFLICT`. Anlagenkauf (Kategorie ASSET,
 * nur Ausgabe, Plan 24d D8): das Ergebnis trägt den Hinweis „Anlagegut anlegen“ mit den Buchungszeilen ohne Anlagegut.
 * Aufgeteilter Eintrag (`parts`): ein Eintrag, eine Nummer, eine Buchung mit mehreren Kategorien; `splitJson` hält die Teile fest.
 *
 * `reverseCashEntry`: Gegeneintrag `REVERSAL` mit neuer Nummer, Journal-Storno nach Spec 3.7, Bestandsprüfung (am Tag des
 * ursprünglichen Eintrags; ein später verschobenes Storno ist nie strenger), Beleg wird gelöst. Einträge aus der Bank
 * (`BANK`) nur über die Rücknahme der Bankzuordnung (`ASSIGNMENT_STATE`).
 *
 * Schreiben nur über den Transaktions-Client von `dbInternal`.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey, berlinParts } from "@/lib/berlin-time";
import { mulDivRoundHalfUp } from "@/lib/money";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError } from "@/domain/errors";
import { cashEntrySchema, cashReverseSchema, type CashPart } from "@/schemas/bank-accounting";
import { AccountingError } from "../errors";
import { TAX_TOLERANCE_CENTS } from "../constants";
import { deductsInputTax, taxCodeByValue } from "../tax-code/codes";
import { isInvoiceInputTax } from "../tax-code/small-business";
import { cleanJournalText } from "../journal/draft";
import { reverseJournalEntryWithinTx, writeJournalEntryWithinTx } from "../journal/write";
import { allocationBlockers, effectiveHeader, INCOMING_DOC_SELECT, INCOMING_ENTITY } from "../incoming/read";
import { cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "../incoming/allocation";
import { planDay } from "../posting/bank";
import { planCashEntry } from "../posting/cash";
import type { ManualCategory } from "../posting/manual";
import { effectiveTaxCode, loadCategoryContext, sameTaxCode } from "../bank/targets/category";
import { assertAccountingEnabledWithinTx, loadCashBookWithinTx, type CashBookRef } from "./book";
import { assetHintForEntryWithinTx } from "../asset/read";
import type { AssetHint } from "../posting/asset";
import { assertCashReversalWithinTx, assertCashRunningWithinTx } from "./read";
import { CASH_DETAIL, CASH_ENTRY_NOT_FOUND, CASH_RECEIPT_NOT_FOUND, cashReversalText } from "./texts";

type Tx = Prisma.TransactionClient;

export const CASH_ENTRY_ENTITY = "CASH_ENTRY";
const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;

export type CashDirection = "IN" | "OUT";
export type CashEntryKind = "CATEGORY" | "BANK" | "COUNT_DIFF" | "REVERSAL";

export interface CashEntryResult {
  id: string;
  cashBookId: string;
  seq: number;
  /** Berliner Buchungstag (ISO). */
  date: string;
  direction: CashDirection;
  amountCents: number;
  kind: CashEntryKind;
  categoryKey: string | null;
  journalEntryId: string;
  receiptId: string | null;
  /** true: gleiche Idempotenz-Id mit gleichem Inhalt schon verbucht, nichts neu geschrieben. */
  replayed: boolean;
  /** Nur bei Anlagenkauf (D8 Plan 24d): Hinweis „Anlagegut anlegen“ mit den Buchungszeilen ohne Anlagegut. */
  hint?: AssetHint;
}

/** Deterministische Id je Firma, Art und Idempotenz-Schlüssel (UUID-Format, ohne Bezug zwischen Firmen). */
export function cashIdFor(orgId: string, kind: "entry" | "count" | "count-diff" | "book", idempotencyKey: string): string {
  const h = createHash("sha256").update(`cash-${kind}:${orgId}:${idempotencyKey}`, "utf8").digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function oppositeDirection(d: CashDirection): CashDirection {
  return d === "IN" ? "OUT" : "IN";
}

function asDirection(value: string): CashDirection {
  if (value === "IN" || value === "OUT") return value;
  throw new AccountingError("VALIDATION");
}

function asKind(value: string): CashEntryKind {
  if (value === "CATEGORY" || value === "BANK" || value === "COUNT_DIFF" || value === "REVERSAL") return value;
  throw new AccountingError("VALIDATION");
}

/** Bewegung des Kassenkontos: Einnahme positiv, Ausgabe negativ. */
export function signedDelta(direction: CashDirection, amountCents: number): number {
  return direction === "IN" ? amountCents : -amountCents;
}

/** Tag (ISO) höchstens heute nach Berliner Kalendertag, sonst `BOOKING_DATE_INVALID`. */
export function assertNotFuture(day: string, now: Date): void {
  const t = berlinParts(now);
  const today = `${String(t.year).padStart(4, "0")}-${String(t.month).padStart(2, "0")}-${String(t.day).padStart(2, "0")}`;
  if (day > today) throw new AccountingError("BOOKING_DATE_INVALID");
}

export async function nextCashSeqWithinTx(tx: Tx, cashBookId: string): Promise<number> {
  const max = await tx.cashEntry.aggregate({ where: { cashBookId }, _max: { seq: true } });
  return (max._max.seq ?? 0) + 1;
}

export interface BookCashEntryParams {
  orgId: string;
  book: CashBookRef;
  id: string;
  kind: "CATEGORY" | "COUNT_DIFF";
  day: string;
  direction: CashDirection;
  amountCents: number;
  categoryKey: string;
  taxCode?: string | undefined;
  /** Aufgeteilter Eintrag; `categoryKey` ist dann nur die Leitkategorie. */
  parts?: readonly CashPart[] | undefined;
  text: string;
  actor: string;
  now: Date;
}

export interface BookedCashEntry {
  id: string;
  seq: number;
  journalEntryId: string;
  taxCode: string | null;
}

/** Teile, wie sie gespeichert werden: mit dem tatsächlich gebuchten Steuerschlüssel. */
function storedParts(categories: readonly ManualCategory[], parts: readonly CashPart[]): { categoryKey: string; taxCode: string | null; amountCents: number }[] {
  return parts.map((x) => ({ categoryKey: x.categoryKey, taxCode: effectiveTaxCode(categories.find((c) => c.key === x.categoryKey), x.taxCode), amountCents: x.amountCents }));
}

/**
 * Leitkategorie eines aufgeteilten Eintrags: der größte Teil mit Belegpflicht (damit ein fehlender Beleg auffällt), sonst der
 * größte Teil.
 */
function leadCategory(categories: readonly { key: string; receiptRequired: boolean }[], parts: readonly CashPart[]): string {
  const needsReceipt = new Set(categories.filter((c) => c.receiptRequired).map((c) => c.key));
  const best = [...parts].sort((a, b) => Number(needsReceipt.has(b.categoryKey)) - Number(needsReceipt.has(a.categoryKey)) || b.amountCents - a.amountCents)[0];
  if (best === undefined) throw new AccountingError("VALIDATION");
  return best.categoryKey;
}

/** Bucht einen Kategorie-/Differenz-Eintrag: Plan, Bestandsprüfung, Journal, Nummer, Eintrag, ChangeLog. */
export async function bookCashEntryWithinTx(tx: Tx, p: BookCashEntryParams): Promise<BookedCashEntry> {
  const { categories, accounts, smallBusiness } = await loadCategoryContext(tx, p.orgId, planDay(p.day));
  const found = categories.find((c) => c.key === p.categoryKey);
  // Eine Kassendifferenz ist nicht steuerbar: nie Steuerschlüssel, nie Kennzahl, unabhängig vom Standard der Kategorie.
  const category = p.kind === "COUNT_DIFF" && found !== undefined ? { ...found, defaultTaxCode: null } : found;
  const draft = planCashEntry({
    direction: p.direction,
    amountCents: p.amountCents,
    day: p.day,
    category,
    ...(p.taxCode !== undefined && p.kind !== "COUNT_DIFF" ? { taxCode: p.taxCode } : {}),
    ...(p.parts !== undefined
      ? { parts: p.parts.map((x) => ({ category: categories.find((c) => c.key === x.categoryKey), amountCents: x.amountCents, ...(x.taxCode !== undefined ? { taxCode: x.taxCode } : {}) })) }
      : {}),
    cashAccount: p.book.accountNumber,
    accounts,
    smallBusiness,
    cashEntryId: p.id,
    text: p.text,
  });
  await assertCashRunningWithinTx(tx, p.orgId, p.book.ledgerAccountId, p.day, signedDelta(p.direction, p.amountCents));
  const journal = await writeJournalEntryWithinTx(tx, p.orgId, draft, { actor: p.actor, now: p.now });
  const seq = await nextCashSeqWithinTx(tx, p.book.id);
  const taxCode = p.kind === "COUNT_DIFF" || p.parts !== undefined ? null : effectiveTaxCode(category, p.taxCode);
  const splitJson = p.parts === undefined ? null : JSON.stringify(storedParts(categories, p.parts));
  await tx.cashEntry.create({
    data: {
      id: p.id,
      orgId: p.orgId,
      cashBookId: p.book.id,
      seq,
      entryDate: planDay(p.day),
      direction: p.direction,
      amountCents: p.amountCents,
      kind: p.kind,
      categoryKey: p.categoryKey,
      taxCode,
      splitJson,
      text: p.text,
      journalEntryId: journal.id,
      createdBy: p.actor,
    },
    select: { id: true },
  });
  await appendChangeLog(tx, {
    orgId: p.orgId,
    entity: CASH_ENTRY_ENTITY,
    entityId: p.id,
    action: "CREATE",
    actor: p.actor,
    at: p.now,
    diff: { cashBookId: p.book.id, seq, kind: p.kind, direction: p.direction, amountCents: p.amountCents, categoryKey: p.categoryKey, taxCode, ...(splitJson === null ? {} : { split: splitJson }), date: p.day, journalEntryId: journal.id },
  });
  return { id: p.id, seq, journalEntryId: journal.id, taxCode };
}

const RECEIPT_ENTITY_ACTION = "LINK";

/** Steuer der Zielbuchung für die Prüfung gegen den Beleg: Steuerschlüssel der geplanten Buchung bzw. die bestehende Buchung. */
export interface ReceiptBookingTax {
  /** Steuerschlüssel der noch zu schreibenden Buchung (Kasseneintrag). */
  taxCode?: string | null;
  /** Aufgeteilter Kasseneintrag: Steuerschlüssel je Teil. */
  parts?: readonly { taxCode: string | null; amountCents: number }[];
  /** Bestehende Geldbuchung (Bankzuordnung, Kasseneintrag): ihre Zeilen werden geprüft. */
  journalEntryId?: string;
}

/** Vorsteuer aus der Rechnung (19/7 %), die die geplante bzw. bestehende Buchung abzieht. § 13b und ig. Erwerb stehen nicht auf dem Beleg. */
async function bookedInvoiceTaxWithinTx(tx: Tx, orgId: string, booking: ReceiptBookingTax, grossCents: number): Promise<number> {
  if (booking.journalEntryId !== undefined) {
    const lines = await tx.journalLine.findMany({ where: { orgId, entryId: booking.journalEntryId, side: "D", taxCode: { not: null }, vatKz: { not: null } }, select: { taxCode: true, amountCents: true } });
    return lines.filter((l) => isInvoiceInputTax(l.taxCode)).reduce((s, l) => s + l.amountCents, 0);
  }
  return (booking.parts ?? [{ taxCode: booking.taxCode ?? null, amountCents: grossCents }]).reduce((sum, p) => {
    const code = p.taxCode !== null && isInvoiceInputTax(p.taxCode) ? taxCodeByValue(p.taxCode) : null;
    return code === null ? sum : sum + mulDivRoundHalfUp(p.amountCents, code.rateBasisPoints, 10000 + code.rateBasisPoints);
  }, 0);
}

/** Enthält die Buchung abziehbare Vorsteuer (eine Zeile mit Vorsteuer-Schlüssel)? */
export async function journalHasInputTaxWithinTx(tx: Tx, orgId: string, journalEntryId: string): Promise<boolean> {
  const lines = await tx.journalLine.findMany({ where: { orgId, entryId: journalEntryId, taxCode: { not: null } }, select: { taxCode: true } });
  return lines.some((l) => deductsInputTax(l.taxCode));
}

/**
 * Beleg für die Verknüpfung prüfen (D6): der Firma, ungebucht, buchbar, EUR, Brutto = Betrag, Belegart passend zur Richtung.
 * Ein Eigenbeleg (`OWN_RECEIPT`) deckt nie Vorsteuer (§ 15 Abs. 1 Nr. 1 UStG verlangt eine Rechnung): enthält die Zielbuchung
 * abziehbare Vorsteuer -> `OWN_RECEIPT_INPUT_TAX`. Weist ein anderer Beleg weniger Umsatzsteuer aus, als die Ausgabe an
 * Vorsteuer abzieht (Toleranz wie bei der Kontierung) -> `RECEIPT_TAX_MISMATCH`; ist seine Steuer nicht bekannt, keine Prüfung.
 */
export async function assertReceiptLinkableWithinTx(tx: Tx, orgId: string, receiptId: string, direction: CashDirection, amountCents: number, booking: ReceiptBookingTax = {}): Promise<void> {
  const row = await tx.incomingInvoice.findFirst({ where: { id: receiptId, orgId }, select: INCOMING_DOC_SELECT });
  if (!row) throw new NotFoundError(CASH_RECEIPT_NOT_FOUND);
  const blockers = allocationBlockers(true, row);
  if (blockers[0] !== undefined) throw new AccountingError(blockers[0]);
  const header = effectiveHeader(row);
  if (header.currency !== null && header.currency !== "EUR") throw new AccountingError("CURRENCY_UNSUPPORTED");
  if (header.grossCents === null || header.grossCents !== amountCents) throw new AccountingError("RECEIPT_AMOUNT_MISMATCH");
  // Ausgabe = Rechnung/Quittung/Eigenbeleg, Einnahme = Gutschrift des Lieferanten.
  if ((row.docType === "CREDIT_NOTE") !== (direction === "IN")) throw new AccountingError("VALIDATION");
  if (row.docType === "OWN_RECEIPT") {
    if (deductsInputTax(booking.taxCode) || booking.parts?.some((p) => deductsInputTax(p.taxCode))) throw new AccountingError("OWN_RECEIPT_INPUT_TAX");
    if (booking.journalEntryId !== undefined && (await journalHasInputTaxWithinTx(tx, orgId, booking.journalEntryId))) throw new AccountingError("OWN_RECEIPT_INPUT_TAX");
  } else if (direction === "OUT" && header.taxCents !== null) {
    if ((await bookedInvoiceTaxWithinTx(tx, orgId, booking, amountCents)) > header.taxCents + TAX_TOLERANCE_CENTS) throw new AccountingError("RECEIPT_TAX_MISMATCH");
  }
}

async function linkReceiptWithinTx(tx: Tx, p: { orgId: string; receiptId: string; journalEntryId: string; cashEntryId: string; actor: string; now: Date }): Promise<void> {
  const upd = await tx.incomingInvoice.updateMany({
    where: { id: p.receiptId, orgId: p.orgId, bookedEntryId: null },
    data: { bookedEntryId: p.journalEntryId, bookedAt: p.now, bookedBy: p.actor, bookingMode: "CASH" },
  });
  if (upd.count !== 1) throw new AccountingError("INCOMING_BOOKED");
  await appendChangeLog(tx, {
    orgId: p.orgId,
    entity: INCOMING_ENTITY,
    entityId: p.receiptId,
    action: RECEIPT_ENTITY_ACTION,
    actor: p.actor,
    at: p.now,
    diff: { mode: "CASH", cashEntryId: p.cashEntryId, journalEntryId: p.journalEntryId },
  });
}

/** Hinweis „Anlagegut anlegen“ (Anlagenkauf, D8 Plan 24d): Kandidatenzeilen der Buchung, sonst Ergebnis unverändert. */
async function withAssetHint(tx: Tx, orgId: string, result: CashEntryResult): Promise<CashEntryResult> {
  const hint = await assetHintForEntryWithinTx(tx, orgId, result.journalEntryId);
  return hint === null ? result : { ...result, hint };
}

/** Gespeicherter Eintrag -> Ergebnis. */
function toResult(
  e: { id: string; cashBookId: string; seq: number; entryDate: Date; direction: string; amountCents: number; kind: string; categoryKey: string | null; journalEntryId: string },
  receiptId: string | null,
  replayed: boolean,
): CashEntryResult {
  return {
    id: e.id,
    cashBookId: e.cashBookId,
    seq: e.seq,
    date: berlinDateKey(e.entryDate),
    direction: asDirection(e.direction),
    amountCents: e.amountCents,
    kind: asKind(e.kind),
    categoryKey: e.categoryKey,
    journalEntryId: e.journalEntryId,
    receiptId,
    replayed,
  };
}

const ENTRY_SELECT = {
  id: true,
  cashBookId: true,
  seq: true,
  entryDate: true,
  direction: true,
  amountCents: true,
  kind: true,
  categoryKey: true,
  taxCode: true,
  splitJson: true,
  text: true,
  journalEntryId: true,
  reversesCashEntryId: true,
  journalEntry: { select: { reason: true, incomingBooked: { select: { id: true } } } },
} as const satisfies Prisma.CashEntrySelect;

export async function addCashEntry(orgId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<CashEntryResult> {
  const input = parseOrValidation(() => cashEntrySchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const id = cashIdFor(orgId, "entry", input.idempotencyKey);
  // Prüfung des Tages ohne Datenbank (Format, Kalender): ungültiges Datum -> VALIDATION.
  planDay(input.date);
  const { parts, categoryKey } = input;
  if ((parts === undefined) === (categoryKey === undefined) || (parts !== undefined && input.taxCode !== undefined)) throw new AccountingError("VALIDATION");
  if (parts !== undefined && parts.reduce((sum, p) => sum + p.amountCents, 0) !== input.amountCents) throw new AccountingError("VALIDATION", [CASH_DETAIL.PARTS_SUM]);

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      // Sperrreihenfolge D12 (Plan 24c): Org -> Umsatz -> Beleg -> Kassenbuch; hier ohne Umsatz: Beleg vor Kasse.
      if (input.receiptId !== undefined) await lockRow(tx, "IncomingInvoice", input.receiptId, orgId);
      await lockRow(tx, "CashBook", input.cashBookId, orgId);
      const book = await loadCashBookWithinTx(tx, orgId, input.cashBookId);

      const existing = await tx.cashEntry.findFirst({ where: { id, orgId }, select: ENTRY_SELECT });
      if (existing) {
        const context = await loadCategoryContext(tx, orgId, planDay(input.date));
        const same =
          existing.cashBookId === book.id &&
          existing.kind === "CATEGORY" &&
          berlinDateKey(existing.entryDate) === input.date &&
          existing.direction === input.direction &&
          existing.amountCents === input.amountCents &&
          existing.text === input.text &&
          (parts !== undefined
            ? existing.splitJson === JSON.stringify(storedParts(context.categories, parts))
            : existing.splitJson === null && categoryKey !== undefined && existing.categoryKey === categoryKey && sameTaxCode(context, categoryKey, input.taxCode, existing.taxCode)) &&
          (existing.journalEntry.incomingBooked?.id ?? null) === (input.receiptId ?? null);
        if (!same) throw new AccountingError("IDEMPOTENCY_CONFLICT");
        return withAssetHint(tx, orgId, toResult(existing, existing.journalEntry.incomingBooked?.id ?? null, true));
      }

      if (book.archived) throw new AccountingError("CASH_BOOK_ARCHIVED");
      assertNotFuture(input.date, now);
      const { categories } = await loadCategoryContext(tx, orgId, planDay(input.date));
      const lead = parts !== undefined ? leadCategory(categories, parts) : categoryKey;
      if (lead === undefined) throw new AccountingError("VALIDATION");
      if (input.receiptId !== undefined) {
        // Steuerschlüssel, mit dem der Eintrag gebucht würde (Eingabe oder Standard der Kategorie): Eigenbeleg nie mit Vorsteuer.
        const booking = parts !== undefined ? { parts: storedParts(categories, parts) } : { taxCode: effectiveTaxCode(categories.find((c) => c.key === lead), input.taxCode) };
        await assertReceiptLinkableWithinTx(tx, orgId, input.receiptId, input.direction, input.amountCents, booking);
      }

      const booked = await bookCashEntryWithinTx(tx, {
        orgId,
        book,
        id,
        kind: "CATEGORY",
        day: input.date,
        direction: input.direction,
        amountCents: input.amountCents,
        categoryKey: lead,
        taxCode: input.taxCode,
        parts,
        text: input.text,
        actor: who,
        now,
      });
      if (input.receiptId !== undefined) {
        await linkReceiptWithinTx(tx, { orgId, receiptId: input.receiptId, journalEntryId: booked.journalEntryId, cashEntryId: id, actor: who, now });
      }
      return withAssetHint(tx, orgId, {
        id,
        cashBookId: book.id,
        seq: booked.seq,
        date: input.date,
        direction: input.direction,
        amountCents: input.amountCents,
        kind: "CATEGORY",
        categoryKey: lead,
        journalEntryId: booked.journalEntryId,
        receiptId: input.receiptId ?? null,
        replayed: false,
      });
    }, TX_OPTIONS),
  );
}

export async function reverseCashEntry(orgId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<CashEntryResult> {
  const input = parseOrValidation(() => cashReverseSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const revId = cashIdFor(orgId, "entry", input.idempotencyKey);

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      // Sperrreihenfolge D12 (Plan 24c): Org -> Beleg -> Kassenbuch. Kasse und verknüpfte Belege werden vorab ohne Sperre
      // gelesen (unveränderlich bzw. nur zum Sperren), alles Maßgebliche nach den Sperren erneut gelesen.
      const head = await tx.cashEntry.findFirst({ where: { id: input.cashEntryId, orgId }, select: { cashBookId: true, journalEntryId: true } });
      if (!head) throw new NotFoundError(CASH_ENTRY_NOT_FOUND);
      const linkedIds = (await tx.incomingInvoice.findMany({ where: { orgId, bookedEntryId: head.journalEntryId, bookingMode: "CASH" }, select: { id: true } })).map((r) => r.id).sort();
      for (const rid of linkedIds) await lockRow(tx, "IncomingInvoice", rid, orgId);
      await lockRow(tx, "CashBook", head.cashBookId, orgId);
      const book = await loadCashBookWithinTx(tx, orgId, head.cashBookId);

      const existing = await tx.cashEntry.findFirst({ where: { id: revId, orgId }, select: ENTRY_SELECT });
      if (existing) {
        if (existing.kind !== "REVERSAL" || existing.reversesCashEntryId !== input.cashEntryId || existing.journalEntry.reason !== cleanJournalText(input.reason)) {
          throw new AccountingError("IDEMPOTENCY_CONFLICT");
        }
        return toResult(existing, null, true);
      }

      const orig = await tx.cashEntry.findFirst({
        where: { id: input.cashEntryId, orgId },
        select: { id: true, seq: true, direction: true, amountCents: true, kind: true, categoryKey: true, taxCode: true, splitJson: true, journalEntryId: true, journalEntry: { select: { bookingDate: true } }, reversedBy: { select: { id: true } } },
      });
      if (!orig) throw new NotFoundError(CASH_ENTRY_NOT_FOUND);
      if (orig.kind === "REVERSAL") throw new AccountingError("REVERSAL_OF_REVERSAL");
      if (orig.reversedBy !== null) throw new AccountingError("ALREADY_REVERSED");
      if (orig.kind === "BANK") throw new AccountingError("ASSIGNMENT_STATE");
      if (book.archived) throw new AccountingError("CASH_BOOK_ARCHIVED");

      const origDirection = asDirection(orig.direction);
      const direction = oppositeDirection(origDirection);
      await assertCashReversalWithinTx(tx, orgId, book.ledgerAccountId, orig.journalEntry.bookingDate, signedDelta(direction, orig.amountCents), now);
      const reversal = await reverseJournalEntryWithinTx(tx, orgId, orig.journalEntryId, { actor: who, now, reason: input.reason });
      const seq = await nextCashSeqWithinTx(tx, book.id);
      await tx.cashEntry.create({
        data: {
          id: revId,
          orgId,
          cashBookId: book.id,
          seq,
          entryDate: reversal.bookingDate,
          direction,
          amountCents: orig.amountCents,
          kind: "REVERSAL",
          categoryKey: orig.categoryKey,
          taxCode: orig.taxCode,
          splitJson: orig.splitJson,
          text: cashReversalText(orig.seq),
          journalEntryId: reversal.id,
          reversesCashEntryId: orig.id,
          createdBy: who,
        },
        select: { id: true },
      });
      const released = await releaseReceiptsWithinTx(tx, orgId, orig.journalEntryId, { actor: who, now, mode: "CASH", ref: { cashEntryId: revId } });
      await appendChangeLog(tx, {
        orgId,
        entity: CASH_ENTRY_ENTITY,
        entityId: revId,
        action: "REVERSE",
        actor: who,
        at: now,
        diff: {
          cashBookId: book.id,
          seq,
          reversesCashEntryId: orig.id,
          reversesSeq: orig.seq,
          direction,
          amountCents: orig.amountCents,
          categoryKey: orig.categoryKey,
          journalEntryId: reversal.id,
          bookingDate: berlinDateKey(reversal.bookingDate),
          shifted: reversal.shifted,
          unlinkedReceiptIds: released,
          reason: input.reason,
        },
      });
      return {
        id: revId,
        cashBookId: book.id,
        seq,
        date: berlinDateKey(reversal.bookingDate),
        direction,
        amountCents: orig.amountCents,
        kind: "REVERSAL",
        categoryKey: orig.categoryKey,
        journalEntryId: reversal.id,
        receiptId: null,
        replayed: false,
      };
    }, TX_OPTIONS),
  );
}

/**
 * Löst die mit der Buchung verknüpften Belege (D6) des Modus (Kasse: Storno des Eintrags; Bank: Rücknahme der Zuordnung):
 * Buchungsfelder leeren (`bookedEntryId`, `bookedAt`, `bookedBy`, `bookingMode`), je Beleg ChangeLog `UNLINK` mit Verweis.
 * Der Aufrufer hat die Belege vorher gesperrt (D12). Liefert die Ids.
 */
export async function releaseReceiptsWithinTx(
  tx: Tx,
  orgId: string,
  journalEntryId: string,
  log: { actor: string; now: Date; mode: "CASH" | "BANK"; ref: { cashEntryId: string } | { assignmentId: string; undoAssignmentId: string } },
): Promise<string[]> {
  const linked = await tx.incomingInvoice.findMany({ where: { orgId, bookedEntryId: journalEntryId, bookingMode: log.mode }, select: { id: true }, orderBy: { id: "asc" } });
  for (const l of linked) {
    const upd = await tx.incomingInvoice.updateMany({ where: { id: l.id, orgId, bookedEntryId: journalEntryId }, data: { bookedEntryId: null, bookedAt: null, bookedBy: null, bookingMode: null } });
    if (upd.count !== 1) throw new AccountingError("ASSIGNMENT_STATE");
    await appendChangeLog(tx, {
      orgId,
      entity: INCOMING_ENTITY,
      entityId: l.id,
      action: "UNLINK",
      actor: log.actor,
      at: log.now,
      diff: { mode: log.mode, ...log.ref, journalEntryId },
    });
  }
  return linked.map((l) => l.id);
}
