/**
 * Journal lesen: Liste (Jahr/Monat/Herkunft, Cursor), Einzelbuchung, Kontensaldo. Nur lesend, immer im Org-Scope.
 */
import { prisma } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { AccountingError } from "@/domain/accounting/errors";
import { JOURNAL_ORIGINS, type JournalListQuery } from "@/schemas/accounting";

export interface JournalLineView {
  lineNo: number;
  accountNumber: number;
  side: string;
  amountCents: number;
  taxCode: string | null;
  vatKz: string | null;
  vatBaseCents: number | null;
  categoryKey: string | null;
  euerKey: string | null;
  deductibleBasisPoints: number;
  settlesEntryId: string | null;
  customerId: string | null;
  text: string | null;
}

export interface JournalEntryView {
  id: string;
  fiscalYear: number;
  seq: number;
  documentDate: Date;
  bookingDate: Date;
  text: string;
  origin: string;
  originId: string | null;
  reversesEntryId: string | null;
  reversedById: string | null;
  reason: string | null;
  actor: string;
  contentSha256: string;
  createdAt: Date;
  totalCents: number;
  lines: JournalLineView[];
}

export interface JournalListResult {
  items: JournalEntryView[];
  nextCursor: string | null;
}

export interface AccountBalance {
  accountNumber: number;
  debitCents: number;
  creditCents: number;
  /** Soll minus Haben. */
  balanceCents: number;
}

const ENTRY_SELECT = {
  id: true,
  fiscalYear: true,
  seq: true,
  documentDate: true,
  bookingDate: true,
  text: true,
  origin: true,
  originId: true,
  reversesEntryId: true,
  reversedBy: { select: { id: true } },
  reason: true,
  actor: true,
  contentSha256: true,
  createdAt: true,
  lines: {
    orderBy: { lineNo: "asc" },
    select: {
      lineNo: true,
      accountNumber: true,
      side: true,
      amountCents: true,
      taxCode: true,
      vatKz: true,
      vatBaseCents: true,
      categoryKey: true,
      euerKey: true,
      deductibleBasisPoints: true,
      settlesEntryId: true,
      customerId: true,
      text: true,
    },
  },
} as const;

interface EntryRow {
  id: string;
  fiscalYear: number;
  seq: number;
  documentDate: Date;
  bookingDate: Date;
  text: string;
  origin: string;
  originId: string | null;
  reversesEntryId: string | null;
  reversedBy: { id: string } | null;
  reason: string | null;
  actor: string;
  contentSha256: string;
  createdAt: Date;
  lines: JournalLineView[];
}

function toView(row: EntryRow): JournalEntryView {
  const { reversedBy, ...rest } = row;
  return {
    ...rest,
    reversedById: reversedBy?.id ?? null,
    totalCents: row.lines.filter((l) => l.side === "D").reduce((sum, l) => sum + l.amountCents, 0),
  };
}

/** Abfrage wie `journalListQuerySchema` (REST/MCP parsen dort); `limit` optional (Standard 50). */
export type JournalListInput = Omit<JournalListQuery, "limit"> & { limit?: number };

const ORIGIN_SET: ReadonlySet<string> = new Set(JOURNAL_ORIGINS);

function checkQuery(input: JournalListInput): JournalListQuery {
  const limit = input.limit ?? 50;
  const ok =
    (input.year === undefined || Number.isInteger(input.year)) &&
    (input.month === undefined || (Number.isInteger(input.month) && input.month >= 1 && input.month <= 12 && input.year !== undefined)) &&
    (input.origin === undefined || ORIGIN_SET.has(input.origin)) &&
    Number.isInteger(limit) && limit >= 1 && limit <= 200 &&
    (input.cursor === undefined || (typeof input.cursor === "string" && input.cursor.length >= 1 && input.cursor.length <= 200));
  if (!ok) throw new AccountingError("VALIDATION");
  return { ...input, limit };
}

/** Buchungen der Firma, neueste zuerst (Jahr, Nummer absteigend); Monat nur zusammen mit Jahr. */
export async function listJournalEntries(orgId: string, input: JournalListInput): Promise<JournalListResult> {
  const q = checkQuery(input);

  const where: { orgId: string; fiscalYear?: number; origin?: string; bookingDate?: { gte: Date; lt: Date } } = { orgId };
  if (q.year !== undefined) where.fiscalYear = q.year;
  if (q.origin !== undefined) where.origin = q.origin;
  if (q.year !== undefined && q.month !== undefined) {
    where.bookingDate = { gte: berlinMidnight(q.year, q.month, 1), lt: berlinMidnight(q.year, q.month + 1, 1) };
  }

  if (q.cursor !== undefined) {
    const anchor = await prisma.journalEntry.findFirst({ where: { id: q.cursor, orgId }, select: { id: true } });
    if (!anchor) throw new AccountingError("VALIDATION");
  }

  const rows = await prisma.journalEntry.findMany({
    where,
    orderBy: [{ fiscalYear: "desc" }, { seq: "desc" }, { id: "desc" }],
    take: q.limit + 1,
    ...(q.cursor !== undefined ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    select: ENTRY_SELECT,
  });
  const page = rows.slice(0, q.limit);
  return {
    items: page.map(toView),
    nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
  };
}

/** Einzelbuchung mit Zeilen; fremde oder unbekannte Id -> null. */
export async function getJournalEntry(orgId: string, id: string): Promise<JournalEntryView | null> {
  if (typeof id !== "string" || id.length === 0 || id.length > 200) return null;
  const row = await prisma.journalEntry.findFirst({ where: { id, orgId }, select: ENTRY_SELECT });
  return row ? toView(row) : null;
}

/** Summe Soll/Haben eines Kontos (Kontonummer-Snapshot), optional je Geschaeftsjahr und/oder bis Buchungsdatum einschliesslich. */
export async function accountBalance(orgId: string, accountNumber: number, opts: { year?: number; until?: Date } = {}): Promise<AccountBalance> {
  if (!Number.isInteger(accountNumber) || accountNumber < 1) throw new AccountingError("VALIDATION");
  const entry: { fiscalYear?: number; bookingDate?: { lte: Date } } = {};
  if (opts.year !== undefined) entry.fiscalYear = opts.year;
  if (opts.until !== undefined) entry.bookingDate = { lte: opts.until };
  const groups = await prisma.journalLine.groupBy({
    by: ["side"],
    where: { orgId, accountNumber, ...(Object.keys(entry).length > 0 ? { entry } : {}) },
    _sum: { amountCents: true },
  });
  let debitCents = 0;
  let creditCents = 0;
  for (const g of groups) {
    const sum = g._sum.amountCents ?? 0;
    if (g.side === "D") debitCents += sum;
    else if (g.side === "C") creditCents += sum;
  }
  return { accountNumber, debitCents, creditCents, balanceCents: debitCents - creditCents };
}
