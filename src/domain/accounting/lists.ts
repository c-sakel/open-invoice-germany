/**
 * Lesende Listen des Buchhaltungskerns: Konten, Buchungskategorien, Buchungsaufgaben. Nur lesend, immer im Org-Scope.
 * Cursor = Id der letzten Zeile (fremde oder unbekannte Id -> VALIDATION).
 */
import { prisma } from "@/lib/db";
import { ACCOUNTING_ERROR_MESSAGES, AccountingError, type AccountingErrorCode } from "@/domain/accounting/errors";
import {
  bookingCategoryListQuerySchema,
  ledgerAccountListQuerySchema,
  postingTaskListQuerySchema,
} from "@/schemas/accounting-lists";
import type { z } from "zod";

export interface LedgerAccountView {
  id: string;
  number: number;
  name: string;
  kind: string;
  systemKey: string | null;
  defaultTaxCode: string | null;
  euerKey: string | null;
  system: boolean;
  archived: boolean;
}

export interface BookingCategoryView {
  id: string;
  key: string;
  name: string;
  direction: string;
  accountNumber: number | null;
  defaultTaxCode: string | null;
  deductibleBasisPoints: number;
  receiptRequired: boolean;
  recurring: boolean;
  system: boolean;
  archived: boolean;
}

export interface PostingTaskView {
  id: string;
  origin: string;
  originId: string;
  status: string;
  reasonCode: string | null;
  reasonText: string | null;
  attempts: number;
  journalEntryId: string | null;
  createdAt: Date;
  updatedAt: Date;
  postedAt: Date | null;
}

export interface ReadPage<T> {
  items: T[];
  nextCursor: string | null;
  total: number;
}

const ACCOUNT_SELECT = { id: true, number: true, name: true, kind: true, systemKey: true, defaultTaxCode: true, euerKey: true, system: true, archived: true } as const;
const CATEGORY_SELECT = {
  id: true,
  key: true,
  name: true,
  direction: true,
  ledgerAccount: { select: { number: true } },
  defaultTaxCode: true,
  deductibleBasisPoints: true,
  receiptRequired: true,
  recurring: true,
  system: true,
  archived: true,
} as const;
const TASK_SELECT = {
  id: true,
  origin: true,
  originId: true,
  status: true,
  reasonCode: true,
  reasonText: true,
  attempts: true,
  journalEntryId: true,
  createdAt: true,
  updatedAt: true,
  postedAt: true,
} as const;

const FALLBACK_REASON = "Buchung nicht möglich";

/** Grundtext immer fest aus dem Grundcode abgeleitet, nie DB-Freitext (kein Stacktrace, keine Kundendaten). */
function fixedReason(code: string | null): string | null {
  if (code === null) return null;
  return Object.hasOwn(ACCOUNTING_ERROR_MESSAGES, code) ? ACCOUNTING_ERROR_MESSAGES[code as AccountingErrorCode] : FALLBACK_REASON;
}

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (!r.success) throw new AccountingError("VALIDATION");
  return r.data;
}

export async function listLedgerAccounts(orgId: string, input: z.input<typeof ledgerAccountListQuerySchema>): Promise<ReadPage<LedgerAccountView>> {
  const q = parse(ledgerAccountListQuerySchema, input);
  const where = { orgId, ...(q.kind !== undefined ? { kind: q.kind } : {}), ...(q.includeArchived ? {} : { archived: false }) };
  if (q.cursor !== undefined && !(await prisma.ledgerAccount.findFirst({ where: { id: q.cursor, orgId }, select: { id: true } }))) throw new AccountingError("VALIDATION");
  const [total, rows] = await Promise.all([
    prisma.ledgerAccount.count({ where }),
    prisma.ledgerAccount.findMany({
      where,
      orderBy: [{ number: "asc" }, { id: "asc" }],
      take: q.limit + 1,
      ...(q.cursor !== undefined ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: ACCOUNT_SELECT,
    }),
  ]);
  const page = rows.slice(0, q.limit);
  return { items: page, nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null, total };
}

export async function listBookingCategories(orgId: string, input: z.input<typeof bookingCategoryListQuerySchema>): Promise<ReadPage<BookingCategoryView>> {
  const q = parse(bookingCategoryListQuerySchema, input);
  const where = { orgId, ...(q.direction !== undefined ? { direction: q.direction } : {}), ...(q.includeArchived ? {} : { archived: false }) };
  if (q.cursor !== undefined && !(await prisma.bookingCategory.findFirst({ where: { id: q.cursor, orgId }, select: { id: true } }))) throw new AccountingError("VALIDATION");
  const [total, rows] = await Promise.all([
    prisma.bookingCategory.count({ where }),
    prisma.bookingCategory.findMany({
      where,
      orderBy: [{ key: "asc" }, { id: "asc" }],
      take: q.limit + 1,
      ...(q.cursor !== undefined ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: CATEGORY_SELECT,
    }),
  ]);
  const page = rows.slice(0, q.limit);
  return {
    items: page.map(({ ledgerAccount, ...rest }) => ({ ...rest, accountNumber: ledgerAccount?.number ?? null })),
    nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
    total,
  };
}

export async function listPostingTasks(orgId: string, input: z.input<typeof postingTaskListQuerySchema>): Promise<ReadPage<PostingTaskView>> {
  const q = parse(postingTaskListQuerySchema, input);
  const where = { orgId, ...(q.status !== undefined ? { status: q.status } : {}), ...(q.origin !== undefined ? { origin: q.origin } : {}) };
  if (q.cursor !== undefined && !(await prisma.postingTask.findFirst({ where: { id: q.cursor, orgId }, select: { id: true } }))) throw new AccountingError("VALIDATION");
  const [total, rows] = await Promise.all([
    prisma.postingTask.count({ where }),
    prisma.postingTask.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: q.limit + 1,
      ...(q.cursor !== undefined ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: TASK_SELECT,
    }),
  ]);
  const page = rows.slice(0, q.limit);
  return {
    items: page.map((r) => ({ ...r, reasonText: fixedReason(r.reasonCode) })),
    nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
    total,
  };
}
