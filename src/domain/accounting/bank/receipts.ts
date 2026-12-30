/**
 * „Beleg fehlt“: Liste, Verknüpfung und Eigenbeleg (GoBD, D6).
 *
 * Liste (`listMissingReceipts`): aktive Kategorie-Zuordnungen von Bankumsätzen und Kasseneinträge (Art CATEGORY, nicht
 * storniert, kein Storno-Eintrag) mit einer Kategorie „Beleg erforderlich“, an deren Buchung noch kein Beleg hängt. Je Zeile
 * Tag, Betrag, Gegenseite, Kategorie, Alter in Tagen und höchstens drei bestätigbare Vorschläge: ungebuchte Belege der
 * Firma mit Brutto = Betrag (genau das verlangt die Verknüpfung), passender Belegart (Ausgabe: Rechnung/Quittung/Eigenbeleg,
 * Einnahme: Gutschrift), Belegdatum höchstens `RECEIPT_SUGGEST_DAYS` vom Buchungstag entfernt; Reihenfolge nach der
 * Punktzahl der Eingangsvorschläge (Belegnummer im Zweck, IBAN-HMAC des Lieferanten, Namenstoken). Ein Betragsabschlag
 * (Skonto) wird nicht vorgeschlagen: die Verknüpfung verlangt Brutto = Betrag. Paginierung per Cursor je Quelle, älteste zuerst.
 *
 * `linkReceipt` (Sperrreihenfolge D12: Org -> Umsatz -> Beleg bzw. Org -> Beleg -> Kasse): hängt einen ungebuchten Beleg an die
 * Geldbuchung einer Kategorie-Zuordnung (`bookingMode BANK`) oder eines Kasseneintrags (`bookingMode CASH`); ein Beleg je
 * Buchung, Brutto = Betrag, EUR, buchbar. Abweichender Betrag -> `RECEIPT_AMOUNT_MISMATCH`, weniger Steuer als gebucht -> `RECEIPT_TAX_MISMATCH`, je mit Hinweis. Die Rücknahme der
 * Zuordnung bzw. das Storno des Eintrags löst die Verknüpfung (Zielhandler). Idempotenz über den Zustand: derselbe Beleg an
 * derselben Buchung -> `replayed`. ChangeLog `INCOMING_INVOICE`/`LINK`.
 *
 * `createOwnReceipt`: Eigenbeleg als PDF/A-3b aus dem Formular, über die Annahme (`receiveIncomingInvoice`) write-once im
 * Archiv mit SHA-256 abgelegt (`docType OWN_RECEIPT`, Kanal `FORM`), Kopfdaten (Tag, Brutto, Empfänger) als Erfassung von
 * Hand in derselben Transaktion; optional anschließend verknüpft, das Ergebnis meldet die Verknüpfung getrennt. Idempotenz:
 * der Dateiname trägt Hash des Schlüssels und Hash des Inhalts; gleicher Schlüssel + gleicher Inhalt -> bestehender Beleg
 * (`replayed`), gleicher Schlüssel + anderer Inhalt -> `IDEMPOTENCY_CONFLICT`. Das PDF trägt nur den Berliner Tag der Erstellung
 * (kein Zeitstempel), damit gleichzeitige gleiche Anfragen dieselben Bytes ergeben und der Dublettenschutz greift.
 * Keine interne Notiz, kein Grundtext im ChangeLog (nur Länge).
 */
import { createHash } from "node:crypto";
import { z, ZodError } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey, berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError } from "@/domain/errors";
import { bankIbanHash } from "@/domain/bank/suggest";
import { suggestIncomingForTransaction, type IncomingCandidate, type IncomingDocType } from "@/domain/bank/match-incoming";
import { ibanOfPayment } from "@/domain/incoming/payment-check";
import { IncomingDuplicateError } from "@/domain/incoming/errors";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { incomingManualSchema } from "@/schemas/incoming";
import { ownReceiptSchema, receiptLinkSchema } from "@/schemas/bank-accounting";
import { AccountingError } from "../errors";
import { RECEIPT_SUGGEST_DAYS } from "../constants";
import { effectiveHeader, INCOMING_DOC_SELECT, INCOMING_ENTITY, isAccountingEnabled } from "../incoming/read";
import { cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "../incoming/allocation";
import { assertAccountingEnabledWithinTx } from "../cash/book";
import { assertNotFuture, assertReceiptLinkableWithinTx, journalHasInputTaxWithinTx, type CashDirection } from "../cash/entry";
import { renderOwnReceiptPdf } from "./own-receipt-pdf";

type Tx = Prisma.TransactionClient;

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;
const DAY_MS = 86_400_000;
const MAX_SUGGESTIONS = 3;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const CANDIDATE_BLOCK = 500;
const SUGGEST_DOC_TYPES = ["INVOICE", "RECEIPT", "CREDIT_NOTE", "OWN_RECEIPT"] as const;

/** Hinweis bei abweichendem Betrag oder abweichender Steuer (feste Zeile, die Oberfläche zeigt das erste Detail). */
export const RECEIPT_MISMATCH_HINT = "Zuordnung zurücknehmen und Beleg kontiert buchen.";
/** Hinweis, wenn ein Eigenbeleg an eine Buchung mit Vorsteuer soll. */
export const RECEIPT_INPUT_TAX_HINT = "Zuordnung zurücknehmen und ohne Vorsteuer buchen.";

const ASSIGNMENT_NOT_FOUND = "Zuordnung nicht gefunden.";
const CASH_ENTRY_NOT_FOUND = "Kassenbucheintrag nicht gefunden.";
const OWN_RECEIPT_CHANNEL = "FORM";

export type ReceiptSource = "BANK" | "CASH";
export type ReceiptDirection = "IN" | "OUT";

export interface ReceiptSuggestion {
  incomingInvoiceId: string;
  number: string | null;
  supplierName: string | null;
  /** Belegdatum `JJJJ-MM-TT` oder null. */
  issueDate: string | null;
  grossCents: number;
  score: number;
  reasons: string[];
}

export interface MissingReceiptRow {
  source: ReceiptSource;
  /** Id der Zuordnung (BANK) bzw. des Kassenbucheintrags (CASH). */
  id: string;
  transactionId: string | null;
  cashBookId: string | null;
  /** Tag der Buchung `JJJJ-MM-TT`. */
  day: string;
  direction: ReceiptDirection;
  amountCents: number;
  counterparty: string | null;
  categoryKey: string;
  categoryName: string;
  ageDays: number;
  suggestions: ReceiptSuggestion[];
}

export interface MissingReceiptPage {
  enabled: boolean;
  rows: MissingReceiptRow[];
  nextCursor: string | null;
}

const listSchema = z
  .object({
    cursor: z.string().min(1).max(600).optional(),
    limit: z.number().int().min(1).max(MAX_LIMIT).optional(),
  })
  .strict();

const positionSchema = z.object({ d: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), id: z.string().min(1).max(64) }).strict();
const cursorSchema = z.object({ b: positionSchema.nullable(), c: positionSchema.nullable() }).strict();
type Position = z.infer<typeof positionSchema>;

function encodeCursor(b: Position | null, c: Position | null): string {
  return Buffer.from(JSON.stringify({ b, c }), "utf8").toString("base64url");
}

function decodeCursor(raw: string | undefined): { b: Position | null; c: Position | null } | null {
  if (raw === undefined) return null;
  try {
    const parsed = cursorSchema.parse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
    return parsed;
  } catch {
    throw new AccountingError("VALIDATION");
  }
}

function dayNumber(iso: string): number {
  return Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / DAY_MS;
}

function isoOf(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function berlinTodayKey(now: Date): string {
  return berlinDateKey(now);
}

function addDays(iso: string, days: number): string {
  return isoOf(new Date((dayNumber(iso) + days) * DAY_MS));
}

function asIncomingDocType(v: string): IncomingDocType | null {
  return v === "INVOICE" || v === "RECEIPT" || v === "CREDIT_NOTE" || v === "OWN_RECEIPT" ? v : null;
}

/** Schlüssel der Kategorien mit Belegpflicht (nicht archiviert oder archiviert: die Buchung besteht trotzdem). */
async function receiptRequiredCategories(orgId: string): Promise<{ keys: string[]; names: Map<string, string> }> {
  const rows = await dbInternal.bookingCategory.findMany({ where: { orgId }, select: { key: true, name: true, receiptRequired: true } });
  return { keys: rows.filter((r) => r.receiptRequired).map((r) => r.key), names: new Map(rows.map((r) => [r.key, r.name])) };
}

interface RawRow {
  source: ReceiptSource;
  id: string;
  transactionId: string | null;
  cashBookId: string | null;
  day: string;
  direction: ReceiptDirection;
  amountCents: number;
  counterparty: string | null;
  categoryKey: string;
  text: string;
  counterpartyIban: string | null;
}

async function loadBankRows(orgId: string, keys: string[], after: Position | null, take: number): Promise<RawRow[]> {
  const cursorFilter: Prisma.BankAssignmentWhereInput =
    after === null
      ? {}
      : { OR: [{ transaction: { bookingDate: { gt: new Date(`${after.d}T00:00:00.000Z`) } } }, { transaction: { bookingDate: new Date(`${after.d}T00:00:00.000Z`) }, id: { gt: after.id } }] };
  const rows = await dbInternal.bankAssignment.findMany({
    where: {
      orgId,
      kind: "ASSIGN",
      target: "CATEGORY",
      undoneBy: { is: null },
      categoryKey: { in: keys },
      journalEntry: { is: { incomingBooked: { is: null } } },
      ...cursorFilter,
    },
    orderBy: [{ transaction: { bookingDate: "asc" } }, { id: "asc" }],
    take,
    select: {
      id: true,
      transactionId: true,
      amountCents: true,
      categoryKey: true,
      transaction: { select: { bookingDate: true, direction: true, counterpartyName: true, counterpartyIban: true, remittance: true } },
    },
  });
  return rows.flatMap((r): RawRow[] =>
    r.categoryKey === null
      ? []
      : [
          {
            source: "BANK",
            id: r.id,
            transactionId: r.transactionId,
            cashBookId: null,
            day: isoOf(r.transaction.bookingDate),
            direction: r.transaction.direction === "CRDT" ? "IN" : "OUT",
            amountCents: r.amountCents,
            counterparty: r.transaction.counterpartyName,
            categoryKey: r.categoryKey,
            text: r.transaction.remittance,
            counterpartyIban: r.transaction.counterpartyIban,
          },
        ],
  );
}

async function loadCashRows(orgId: string, keys: string[], after: Position | null, take: number): Promise<RawRow[]> {
  const [y, m, d] = after === null ? [0, 0, 0] : [Number(after.d.slice(0, 4)), Number(after.d.slice(5, 7)), Number(after.d.slice(8, 10))];
  const cursorFilter: Prisma.CashEntryWhereInput =
    after === null ? {} : { OR: [{ entryDate: { gt: berlinMidnight(y, m, d) } }, { entryDate: berlinMidnight(y, m, d), id: { gt: after.id } }] };
  const rows = await dbInternal.cashEntry.findMany({
    where: {
      orgId,
      kind: "CATEGORY",
      reversesCashEntryId: null,
      reversedBy: { is: null },
      categoryKey: { in: keys },
      journalEntry: { is: { incomingBooked: { is: null } } },
      ...cursorFilter,
    },
    orderBy: [{ entryDate: "asc" }, { id: "asc" }],
    take,
    select: { id: true, cashBookId: true, entryDate: true, direction: true, amountCents: true, categoryKey: true, text: true, cashBook: { select: { name: true } } },
  });
  return rows.flatMap((r): RawRow[] =>
    r.categoryKey === null
      ? []
      : [
          {
            source: "CASH",
            id: r.id,
            transactionId: null,
            cashBookId: r.cashBookId,
            day: berlinDateKey(r.entryDate),
            direction: r.direction === "IN" ? "IN" : "OUT",
            amountCents: r.amountCents,
            counterparty: r.cashBook.name,
            categoryKey: r.categoryKey,
            text: r.text,
            counterpartyIban: null,
          },
        ],
  );
}

interface LoadedCandidate {
  id: string;
  docType: IncomingDocType;
  number: string | null;
  supplierName: string | null;
  issueDate: Date | null;
  grossCents: number;
  ibanHash: string | null;
}

/** Ungebuchte, bestätigbar verknüpfbare Belege (EUR, Brutto > 0), gruppiert nach Brutto. */
async function loadCandidatesByGross(orgId: string): Promise<Map<number, LoadedCandidate[]>> {
  const out = new Map<number, LoadedCandidate[]>();
  let cursor: string | undefined;
  for (;;) {
    const rows = await dbInternal.incomingInvoice.findMany({
      where: { orgId, bookedEntryId: null, docType: { in: [...SUGGEST_DOC_TYPES] }, status: { not: "REJECTED" }, duplicateOfId: null },
      select: { ...INCOMING_DOC_SELECT, paymentJson: true },
      orderBy: { id: "asc" },
      take: CANDIDATE_BLOCK,
      ...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
    });
    for (const r of rows) {
      const docType = asIncomingDocType(r.docType);
      const header = effectiveHeader(r);
      if (docType === null || header.currency !== "EUR" || header.grossCents === null || header.grossCents <= 0) continue;
      const list = out.get(header.grossCents) ?? [];
      list.push({ id: r.id, docType, number: header.number, supplierName: header.supplierName, issueDate: header.issueDate, grossCents: header.grossCents, ibanHash: bankIbanHash(ibanOfPayment(r.paymentJson, r.manualJson)) });
      out.set(header.grossCents, list);
    }
    if (rows.length < CANDIDATE_BLOCK) break;
    cursor = rows[rows.length - 1]!.id;
  }
  return out;
}

function suggestionsFor(row: RawRow, byGross: Map<number, LoadedCandidate[]>): ReceiptSuggestion[] {
  const list = byGross.get(row.amountCents);
  if (list === undefined) return [];
  const credit = row.direction === "IN";
  const eligible = list.filter((c) => {
    if ((c.docType === "CREDIT_NOTE") !== credit) return false;
    if (c.issueDate === null) return true;
    return Math.abs(dayNumber(berlinDateKey(c.issueDate)) - dayNumber(row.day)) <= RECEIPT_SUGGEST_DAYS;
  });
  if (eligible.length === 0) return [];
  const byId = new Map(eligible.map((c) => [c.id, c]));
  const ibanHash = bankIbanHash(row.counterpartyIban);
  const candidates: IncomingCandidate[] = eligible.map((c) => ({
    id: c.id,
    docType: c.docType,
    number: c.number,
    supplierName: c.supplierName,
    supplierIbanHash: c.ibanHash,
    currency: "EUR",
    openCents: c.grossCents,
    issueDate: c.issueDate,
    skontoTerms: [],
    hasPayments: true,
  }));
  const scored = suggestIncomingForTransaction(
    {
      bookingDate: new Date(`${row.day}T00:00:00.000Z`),
      amountCents: row.amountCents,
      currency: "EUR",
      direction: credit ? "CRDT" : "DBIT",
      counterpartyName: row.source === "BANK" ? row.counterparty : null,
      counterpartyIbanHash: ibanHash,
      remittance: row.text,
    },
    candidates,
    { ibanHash },
  );
  return scored.slice(0, MAX_SUGGESTIONS).flatMap((s): ReceiptSuggestion[] => {
    const c = byId.get(s.incomingInvoiceId);
    if (c === undefined) return [];
    return [{ incomingInvoiceId: c.id, number: c.number, supplierName: c.supplierName, issueDate: c.issueDate === null ? null : berlinDateKey(c.issueDate), grossCents: c.grossCents, score: s.score, reasons: s.reasons }];
  });
}

/**
 * Buchungen mit Belegpflicht ohne Beleg, älteste zuerst. Buchhaltung aus -> leere Liste. Fremde Daten kommen nie vor
 * (alle Abfragen mit Org-Filter).
 */
export async function listMissingReceipts(orgId: string, raw: { cursor?: string; limit?: number } = {}, options: WriteOptions = {}): Promise<MissingReceiptPage> {
  const input = parseOrValidation(() => listSchema.parse(raw));
  const now = resolveNow(options);
  const limit = input.limit ?? DEFAULT_LIMIT;
  if (!(await isAccountingEnabled(dbInternal, orgId))) return { enabled: false, rows: [], nextCursor: null };
  const cursor = decodeCursor(input.cursor);
  const { keys, names } = await receiptRequiredCategories(orgId);
  if (keys.length === 0) return { enabled: true, rows: [], nextCursor: null };

  const [bank, cash] = await Promise.all([loadBankRows(orgId, keys, cursor?.b ?? null, limit + 1), loadCashRows(orgId, keys, cursor?.c ?? null, limit + 1)]);
  // Mischen unter Erhalt der Reihenfolge je Quelle (nach Tag; bei gleichem Tag zuerst die Bank).
  const merged: RawRow[] = [];
  let bi = 0;
  let ci = 0;
  while (merged.length < limit + 1 && (bi < bank.length || ci < cash.length)) {
    const b = bank[bi];
    const c = cash[ci];
    if (b !== undefined && (c === undefined || b.day <= c.day)) {
      merged.push(b);
      bi += 1;
    } else if (c !== undefined) {
      merged.push(c);
      ci += 1;
    }
  }
  const page = merged.slice(0, limit);
  const more = merged.length > limit;
  const lastBank = [...page].reverse().find((r) => r.source === "BANK");
  const lastCash = [...page].reverse().find((r) => r.source === "CASH");
  const nextCursor = more
    ? encodeCursor(lastBank ? { d: lastBank.day, id: lastBank.id } : (cursor?.b ?? null), lastCash ? { d: lastCash.day, id: lastCash.id } : (cursor?.c ?? null))
    : null;

  const byGross = page.length > 0 ? await loadCandidatesByGross(orgId) : new Map<number, LoadedCandidate[]>();
  const today = berlinTodayKey(now);
  const rows: MissingReceiptRow[] = page.map((r) => ({
    source: r.source,
    id: r.id,
    transactionId: r.transactionId,
    cashBookId: r.cashBookId,
    day: r.day,
    direction: r.direction,
    amountCents: r.amountCents,
    counterparty: r.counterparty,
    categoryKey: r.categoryKey,
    categoryName: names.get(r.categoryKey) ?? r.categoryKey,
    ageDays: Math.max(0, dayNumber(today) - dayNumber(r.day)),
    suggestions: suggestionsFor(r, byGross),
  }));
  return { enabled: true, rows, nextCursor };
}

/**
 * Anzahl der Buchungen mit Belegpflicht ohne Beleg, deren Tag mindestens `olderThanDays` Tage zurückliegt (Berliner Tag).
 * Nur die Anzahl, nie Beträge oder Namen (Benachrichtigung).
 */
export async function countMissingReceipts(orgId: string, olderThanDays: number, now: Date): Promise<number> {
  if (!(await isAccountingEnabled(dbInternal, orgId))) return 0;
  const { keys } = await receiptRequiredCategories(orgId);
  if (keys.length === 0) return 0;
  const lastDay = addDays(berlinTodayKey(now), -olderThanDays);
  const afterLast = addDays(lastDay, 1);
  const noReceipt = { is: { incomingBooked: { is: null } } } as const;
  const [bank, cash] = await Promise.all([
    dbInternal.bankAssignment.count({
      where: { orgId, kind: "ASSIGN", target: "CATEGORY", undoneBy: { is: null }, categoryKey: { in: keys }, journalEntry: noReceipt, transaction: { bookingDate: { lt: new Date(`${afterLast}T00:00:00.000Z`) } } },
    }),
    dbInternal.cashEntry.count({
      where: {
        orgId,
        kind: "CATEGORY",
        reversesCashEntryId: null,
        reversedBy: { is: null },
        categoryKey: { in: keys },
        journalEntry: noReceipt,
        entryDate: { lt: berlinMidnight(Number(afterLast.slice(0, 4)), Number(afterLast.slice(5, 7)), Number(afterLast.slice(8, 10))) },
      },
    }),
  ]);
  return bank + cash;
}

export interface ReceiptLinkResult {
  incomingInvoiceId: string;
  mode: "BANK" | "CASH";
  /** Geldbuchung, an der der Beleg hängt. */
  journalEntryId: string;
  /** true: derselbe Beleg hing schon an dieser Buchung, nichts geschrieben. */
  replayed: boolean;
}

/** Prüfung nach den Belegregeln der Kasse (Eigenbeleg nie an einer Buchung mit Vorsteuer); ein abweichender Betrag trägt den festen Hinweis. */
async function assertLinkable(tx: Tx, orgId: string, receiptId: string, direction: CashDirection, amountCents: number, journalEntryId: string): Promise<void> {
  try {
    await assertReceiptLinkableWithinTx(tx, orgId, receiptId, direction, amountCents, { journalEntryId });
  } catch (e) {
    if (e instanceof AccountingError && e.code === "RECEIPT_AMOUNT_MISMATCH") throw new AccountingError("RECEIPT_AMOUNT_MISMATCH", [RECEIPT_MISMATCH_HINT]);
    if (e instanceof AccountingError && e.code === "OWN_RECEIPT_INPUT_TAX") throw new AccountingError("OWN_RECEIPT_INPUT_TAX", [RECEIPT_INPUT_TAX_HINT]);
    if (e instanceof AccountingError && e.code === "RECEIPT_TAX_MISMATCH") throw new AccountingError("RECEIPT_TAX_MISMATCH", [RECEIPT_MISMATCH_HINT]);
    throw e;
  }
}

async function attach(tx: Tx, p: { orgId: string; receiptId: string; journalEntryId: string; mode: "BANK" | "CASH"; refKey: "assignmentId" | "cashEntryId"; refId: string; actor: string; now: Date }): Promise<void> {
  const upd = await tx.incomingInvoice.updateMany({
    where: { id: p.receiptId, orgId: p.orgId, bookedEntryId: null },
    data: { bookedEntryId: p.journalEntryId, bookedAt: p.now, bookedBy: p.actor, bookingMode: p.mode },
  });
  if (upd.count !== 1) throw new AccountingError("INCOMING_BOOKED");
  await appendChangeLog(tx, {
    orgId: p.orgId,
    entity: INCOMING_ENTITY,
    entityId: p.receiptId,
    action: "LINK",
    actor: p.actor,
    at: p.now,
    diff: { mode: p.mode, [p.refKey]: p.refId, journalEntryId: p.journalEntryId },
  });
}

/** Belegseite einer Buchung: derselbe Beleg -> Replay, anderer Beleg -> `ASSIGNMENT_STATE` (ein Beleg je Buchung). */
async function existingLink(tx: Tx, orgId: string, journalEntryId: string, receiptId: string, mode: "BANK" | "CASH"): Promise<boolean> {
  const linked = await tx.incomingInvoice.findFirst({ where: { orgId, bookedEntryId: journalEntryId }, select: { id: true, bookingMode: true } });
  if (linked === null) return false;
  if (linked.id === receiptId && linked.bookingMode === mode) return true;
  throw new AccountingError("ASSIGNMENT_STATE");
}

async function linkBank(tx: Tx, orgId: string, assignmentId: string, receiptId: string, actor: string, now: Date): Promise<ReceiptLinkResult> {
  const head = await tx.bankAssignment.findFirst({ where: { id: assignmentId, orgId }, select: { transactionId: true } });
  if (!head) throw new NotFoundError(ASSIGNMENT_NOT_FOUND);
  await lockRow(tx, "BankTransaction", head.transactionId, orgId);
  await lockRow(tx, "IncomingInvoice", receiptId, orgId);
  const a = await tx.bankAssignment.findFirst({
    where: { id: assignmentId, orgId },
    select: { kind: true, target: true, amountCents: true, journalEntryId: true, undoneBy: { select: { id: true } }, transaction: { select: { direction: true, currency: true } } },
  });
  if (!a) throw new NotFoundError(ASSIGNMENT_NOT_FOUND);
  if (a.kind !== "ASSIGN" || a.target !== "CATEGORY" || a.undoneBy !== null || a.journalEntryId === null) throw new AccountingError("ASSIGNMENT_STATE");
  if (await existingLink(tx, orgId, a.journalEntryId, receiptId, "BANK")) return { incomingInvoiceId: receiptId, mode: "BANK", journalEntryId: a.journalEntryId, replayed: true };
  await assertLinkable(tx, orgId, receiptId, a.transaction.direction === "CRDT" ? "IN" : "OUT", a.amountCents, a.journalEntryId);
  await attach(tx, { orgId, receiptId, journalEntryId: a.journalEntryId, mode: "BANK", refKey: "assignmentId", refId: assignmentId, actor, now });
  return { incomingInvoiceId: receiptId, mode: "BANK", journalEntryId: a.journalEntryId, replayed: false };
}

async function linkCash(tx: Tx, orgId: string, cashEntryId: string, receiptId: string, actor: string, now: Date): Promise<ReceiptLinkResult> {
  const head = await tx.cashEntry.findFirst({ where: { id: cashEntryId, orgId }, select: { cashBookId: true } });
  if (!head) throw new NotFoundError(CASH_ENTRY_NOT_FOUND);
  await lockRow(tx, "IncomingInvoice", receiptId, orgId);
  await lockRow(tx, "CashBook", head.cashBookId, orgId);
  const e = await tx.cashEntry.findFirst({
    where: { id: cashEntryId, orgId },
    select: { kind: true, direction: true, amountCents: true, journalEntryId: true, reversesCashEntryId: true, reversedBy: { select: { id: true } } },
  });
  if (!e) throw new NotFoundError(CASH_ENTRY_NOT_FOUND);
  if (e.kind !== "CATEGORY" || e.reversesCashEntryId !== null || e.reversedBy !== null) throw new AccountingError("ASSIGNMENT_STATE");
  if (await existingLink(tx, orgId, e.journalEntryId, receiptId, "CASH")) return { incomingInvoiceId: receiptId, mode: "CASH", journalEntryId: e.journalEntryId, replayed: true };
  await assertLinkable(tx, orgId, receiptId, e.direction === "IN" ? "IN" : "OUT", e.amountCents, e.journalEntryId);
  await attach(tx, { orgId, receiptId, journalEntryId: e.journalEntryId, mode: "CASH", refKey: "cashEntryId", refId: cashEntryId, actor, now });
  return { incomingInvoiceId: receiptId, mode: "CASH", journalEntryId: e.journalEntryId, replayed: false };
}

export async function linkReceipt(orgId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<ReceiptLinkResult> {
  const input = parseOrValidation(() => receiptLinkSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      if (input.assignmentId !== undefined) return linkBank(tx, orgId, input.assignmentId, input.incomingInvoiceId, who, now);
      if (input.cashEntryId !== undefined) return linkCash(tx, orgId, input.cashEntryId, input.incomingInvoiceId, who, now);
      throw new AccountingError("VALIDATION");
    }, TX_OPTIONS),
  );
}

export interface OwnReceiptResult {
  incomingInvoiceId: string;
  /** Kurzkennung auf dem Beleg. */
  reference: string;
  sha256: string;
  /** Pfad der Ablage relativ zum Archiv. */
  archivePath: string;
  /** true: der Schlüssel war schon verbraucht, der bestehende Beleg wird zurückgegeben. */
  replayed: boolean;
  link: { requested: boolean; linked: boolean; mode: "BANK" | "CASH" | null; journalEntryId: string | null; code: string | null };
}

function canonicalSha(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

interface LinkTarget {
  mode: "BANK" | "CASH";
  assignmentId?: string;
  cashEntryId?: string;
  amountCents: number;
  direction: ReceiptDirection;
}

/**
 * Ziel der optionalen Verknüpfung vorab prüfen (der Firma, aktiv, ohne Beleg, Betrag, Ausgabe, ohne Vorsteuer): nichts ablegen,
 * wenn es nicht passt. Ein Eigenbeleg deckt nie Vorsteuer (`OWN_RECEIPT_INPUT_TAX`).
 */
async function preflightTarget(orgId: string, input: { assignmentId?: string | undefined; cashEntryId?: string | undefined }, amountCents: number): Promise<LinkTarget | null> {
  if (input.assignmentId !== undefined && input.cashEntryId !== undefined) throw new AccountingError("VALIDATION");
  let target: LinkTarget;
  let journalEntryId: string;
  if (input.assignmentId !== undefined) {
    const a = await dbInternal.bankAssignment.findFirst({
      where: { id: input.assignmentId, orgId },
      select: { kind: true, target: true, amountCents: true, journalEntryId: true, undoneBy: { select: { id: true } }, transaction: { select: { direction: true } } },
    });
    if (!a) throw new NotFoundError(ASSIGNMENT_NOT_FOUND);
    if (a.kind !== "ASSIGN" || a.target !== "CATEGORY" || a.undoneBy !== null || a.journalEntryId === null) throw new AccountingError("ASSIGNMENT_STATE");
    journalEntryId = a.journalEntryId;
    target = { mode: "BANK", assignmentId: input.assignmentId, amountCents: a.amountCents, direction: a.transaction.direction === "CRDT" ? "IN" : "OUT" };
  } else if (input.cashEntryId !== undefined) {
    const e = await dbInternal.cashEntry.findFirst({
      where: { id: input.cashEntryId, orgId },
      select: { kind: true, direction: true, amountCents: true, journalEntryId: true, reversesCashEntryId: true, reversedBy: { select: { id: true } } },
    });
    if (!e) throw new NotFoundError(CASH_ENTRY_NOT_FOUND);
    if (e.kind !== "CATEGORY" || e.reversesCashEntryId !== null || e.reversedBy !== null) throw new AccountingError("ASSIGNMENT_STATE");
    journalEntryId = e.journalEntryId;
    target = { mode: "CASH", cashEntryId: input.cashEntryId, amountCents: e.amountCents, direction: e.direction === "IN" ? "IN" : "OUT" };
  } else {
    return null;
  }
  // Ein Eigenbeleg belegt eine Ausgabe (nie eine Einnahme); der Betrag muss zur Buchung passen.
  if (target.direction !== "OUT") throw new AccountingError("VALIDATION");
  if (target.amountCents !== amountCents) throw new AccountingError("RECEIPT_AMOUNT_MISMATCH", [RECEIPT_MISMATCH_HINT]);
  const taken = await dbInternal.incomingInvoice.findFirst({ where: { orgId, bookedEntryId: journalEntryId }, select: { id: true } });
  if (taken !== null) throw new AccountingError("ASSIGNMENT_STATE");
  if (await journalHasInputTaxWithinTx(dbInternal, orgId, journalEntryId)) throw new AccountingError("OWN_RECEIPT_INPUT_TAX", [RECEIPT_INPUT_TAX_HINT]);
  return target;
}

/** Kategorie der Zielbuchung (Bankzuordnung bzw. Kasseneintrag der Firma); ohne Ziel null. Fremd/unbekannt -> 404. */
async function targetCategoryKey(orgId: string, input: { assignmentId?: string | undefined; cashEntryId?: string | undefined }): Promise<string | null> {
  if (input.assignmentId !== undefined) {
    const a = await dbInternal.bankAssignment.findFirst({ where: { id: input.assignmentId, orgId }, select: { categoryKey: true } });
    if (!a) throw new NotFoundError(ASSIGNMENT_NOT_FOUND);
    if (a.categoryKey === null) throw new AccountingError("ASSIGNMENT_STATE");
    return a.categoryKey;
  }
  if (input.cashEntryId !== undefined) {
    const e = await dbInternal.cashEntry.findFirst({ where: { id: input.cashEntryId, orgId }, select: { categoryKey: true } });
    if (!e) throw new NotFoundError(CASH_ENTRY_NOT_FOUND);
    if (e.categoryKey === null) throw new AccountingError("ASSIGNMENT_STATE");
    return e.categoryKey;
  }
  return null;
}

export async function createOwnReceipt(orgId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<OwnReceiptResult> {
  const input = parseOrValidation(() => ownReceiptSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  if (!(await isAccountingEnabled(dbInternal, orgId))) throw new AccountingError("NOT_ENABLED");
  assertNotFuture(input.date, now);

  // Ziel nur nach Eingabe (Modus, Id); die Vorabprüfung folgt erst nach der Idempotenzprüfung (Replay nach Erfolg).
  if (input.assignmentId !== undefined && input.cashEntryId !== undefined) throw new AccountingError("VALIDATION");
  const target: Pick<LinkTarget, "mode" | "assignmentId" | "cashEntryId"> | null =
    input.assignmentId !== undefined ? { mode: "BANK", assignmentId: input.assignmentId } : input.cashEntryId !== undefined ? { mode: "CASH", cashEntryId: input.cashEntryId } : null;
  // Zweck (Kategorie): bei Verknüpfung aus der Buchung (eine abweichende Angabe -> VALIDATION), sonst Pflichtangabe.
  const bookedCategoryKey = await targetCategoryKey(orgId, input);
  const categoryKey = bookedCategoryKey ?? input.categoryKey;
  if (categoryKey === undefined) throw new AccountingError("VALIDATION");
  if (bookedCategoryKey !== null && input.categoryKey !== undefined && input.categoryKey !== bookedCategoryKey) throw new AccountingError("VALIDATION");
  const category = await dbInternal.bookingCategory.findFirst({ where: { orgId, key: categoryKey }, select: { name: true, archived: true } });
  // Eine archivierte Kategorie nur, wenn die Buchung sie schon trägt.
  if (!category || (category.archived && bookedCategoryKey === null)) throw new AccountingError("CATEGORY_UNUSABLE");

  const keyHash = createHash("sha256").update(`own-receipt:${orgId}:${input.idempotencyKey}`, "utf8").digest("hex");
  // `t` bleibt fest null (früher Steuerschlüssel; ein Eigenbeleg trägt keinen): gleiche Bytes und Dateinamen wie zuvor.
  const contentHash = canonicalSha({ d: input.date, a: input.amountCents, p: input.payee, r: input.reason, c: categoryKey, t: null });
  const fileName = `eigenbeleg-${keyHash.slice(0, 12)}-${contentHash.slice(0, 12)}.pdf`;
  const reference = `EB-${keyHash.slice(0, 8).toUpperCase()}`;

  const finish = async (incomingInvoiceId: string, replayed: boolean): Promise<OwnReceiptResult> => {
    const row = await dbInternal.incomingInvoice.findFirstOrThrow({ where: { id: incomingInvoiceId, orgId }, select: { originalSha256: true, originalPath: true } });
    let link: OwnReceiptResult["link"] = { requested: false, linked: false, mode: null, journalEntryId: null, code: null };
    if (target !== null) {
      link = { requested: true, linked: false, mode: target.mode, journalEntryId: null, code: null };
      try {
        const res = await linkReceipt(orgId, { ...(target.assignmentId !== undefined ? { assignmentId: target.assignmentId } : { cashEntryId: target.cashEntryId }), incomingInvoiceId, idempotencyKey: input.idempotencyKey }, who, { now });
        link = { requested: true, linked: true, mode: res.mode, journalEntryId: res.journalEntryId, code: null };
      } catch (e) {
        if (e instanceof AccountingError) link = { ...link, code: e.code };
        else if (e instanceof NotFoundError) link = { ...link, code: "NOT_FOUND" };
        else throw e;
      }
    }
    return { incomingInvoiceId, reference, sha256: row.originalSha256, archivePath: row.originalPath, replayed, link };
  };

  // Idempotenz: gleicher Schlüssel + gleicher Inhalt -> bestehender Beleg; gleicher Schlüssel + anderer Inhalt -> Konflikt.
  const prior = await dbInternal.incomingInvoice.findFirst({
    where: { orgId, channel: OWN_RECEIPT_CHANNEL, docType: "OWN_RECEIPT", originalFileName: { startsWith: `eigenbeleg-${keyHash.slice(0, 12)}-` } },
    select: { id: true, originalFileName: true },
  });
  if (prior !== null) {
    if (prior.originalFileName !== fileName) throw new AccountingError("IDEMPOTENCY_CONFLICT");
    return finish(prior.id, true);
  }
  await preflightTarget(orgId, input, input.amountCents);

  const org = await dbInternal.organization.findUnique({ where: { id: orgId }, select: { legalName: true, addressLine1: true, postalCode: true, city: true } });
  if (!org) throw new NotFoundError("Firma nicht gefunden.");
  const t = berlinParts(now);
  const createdDay = berlinMidnight(t.year, t.month, t.day);
  const pdf = await renderOwnReceiptPdf({
    reference,
    day: input.date,
    amountCents: input.amountCents,
    payee: input.payee,
    reason: input.reason,
    categoryName: category.name,
    issuer: { name: org.legalName, addressLine1: org.addressLine1, postalCode: org.postalCode, city: org.city },
    createdBy: who,
    createdAt: createdDay,
  });
  const manual = incomingManualSchema.parse({ supplierName: input.payee, issueDate: input.date, grossCents: input.amountCents, currency: "EUR" });

  try {
    const received = await receiveIncomingInvoice(orgId, pdf, {
      fileName,
      channel: OWN_RECEIPT_CHANNEL,
      actor: who,
      now,
      docType: "OWN_RECEIPT",
      withinTx: async (tx, incomingInvoiceId) => {
        await tx.incomingInvoice.update({ where: { id: incomingInvoiceId }, data: { manualJson: JSON.stringify(manual) }, select: { id: true } });
        await appendChangeLog(tx, {
          orgId,
          entity: INCOMING_ENTITY,
          entityId: incomingInvoiceId,
          action: "OWN_RECEIPT",
          actor: who,
          at: now,
          diff: { date: input.date, grossCents: input.amountCents, categoryKey, reasonLength: input.reason.length, reference },
        });
      },
    });
    return finish(received.id, false);
  } catch (e) {
    // Gleichzeitige gleiche Anfrage (gleiche Bytes): der Gewinner liegt schon, derselbe Beleg.
    if (e instanceof IncomingDuplicateError) {
      const winner = await dbInternal.incomingInvoice.findFirst({ where: { id: e.existingId, orgId, channel: OWN_RECEIPT_CHANNEL, docType: "OWN_RECEIPT", originalFileName: fileName }, select: { id: true } });
      if (winner !== null) return finish(winner.id, true);
    }
    if (e instanceof ZodError) throw new AccountingError("VALIDATION");
    throw e;
  }
}
