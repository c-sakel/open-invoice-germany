/** Einnahmen lesen: Liste mit Status und Suche, Detail samt Zahlungen, passende Geldeingaenge, naechster Entwurf. */
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { ciContains, dbInternal } from "@/lib/db";
import { berlinDayStart } from "@/lib/berlin-time";
import { NotFoundError } from "@/domain/errors";
import { incomeSuggestionsForPage } from "@/domain/bank/suggest";
import { parseDecimalInput } from "@/lib/money";
import { addIsoDays, isIsoDay } from "@/lib/iso-day";
import { berlinDayOfIso } from "@/domain/accounting/incoming/read";
import { costCenterFilterSchema, costCenterWhere } from "@/schemas/cost-center";
import { INCOME_LIST_FILTERS, INCOME_PAGE_SIZE, type IncomeListFilter } from "@/schemas/income";
import { findIncomeConflicts, type IncomeConflict } from "./duplicates";
import { parseIncomeSuggestion } from "./extract";
import { INCOME_OPEN_SELECT, openOf, settledOf } from "./open";
import { incomeSign, incomeState, type IncomeState } from "./types";

const LIST_SELECT = {
  id: true, number: true, issueDate: true, dueDate: true, customerId: true, buyerName: true, description: true, taxScheme: true, netCents: true, taxCents: true,
  createdAt: true, originalSha256: true, customer: { select: { name: true } }, ...INCOME_OPEN_SELECT,
} as const satisfies Prisma.ExternalIncomeSelect;
type ListRow = Prisma.ExternalIncomeGetPayload<{ select: typeof LIST_SELECT }>;

export interface IncomeListItem {
  id: string;
  kind: string;
  state: IncomeState;
  number: string | null;
  partner: string | null;
  description: string | null;
  issueDate: Date | null;
  dueDate: Date | null;
  /** Korrekturen negativ. */
  grossCents: number;
  openCents: number;
  hasFile: boolean;
}

function itemOf(r: ListRow, today: Date): IncomeListItem {
  const openCents = openOf(r);
  return {
    id: r.id,
    kind: r.kind,
    state: incomeState({ kind: r.kind, status: r.status, openCents, settledCents: settledOf(r), dueDate: r.dueDate }, today),
    number: r.number,
    partner: r.buyerName ?? r.customer?.name ?? null,
    description: r.description,
    issueDate: r.issueDate,
    dueDate: r.dueDate,
    grossCents: incomeSign(r.kind) * r.grossCents,
    openCents,
    hasFile: r.originalSha256 !== null,
  };
}

const isoDay = z.string().refine(isIsoDay, "Kein gültiges Datum");

export const incomeListQuerySchema = z
  .object({
    status: z.enum(INCOME_LIST_FILTERS, "Status: ungültig.").default("all"),
    q: z.string().trim().max(100).default(""),
    customerId: z.string().max(64).optional(),
    costCenterId: costCenterFilterSchema.optional(),
    from: isoDay.optional().describe("Belegdatum ab, JJJJ-MM-TT"),
    to: isoDay.optional().describe("Belegdatum bis, JJJJ-MM-TT"),
    limit: z.coerce.number().int().min(1).max(100).default(INCOME_PAGE_SIZE),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();
export type IncomeListQuery = z.input<typeof incomeListQuerySchema>;

function searchWhere(q: string): Prisma.ExternalIncomeWhereInput {
  if (q === "") return {};
  const cents = parseDecimalInput(q, 2);
  return {
    OR: [
      { number: ciContains(q) },
      { buyerName: ciContains(q) },
      { description: ciContains(q) },
      { customer: { is: { name: ciContains(q) } } },
      ...(cents !== null && cents > 0 && Number.isSafeInteger(cents) && cents <= 2_147_483_647 ? [{ grossCents: cents }] : []),
    ],
  };
}

const STATES: Partial<Record<IncomeListFilter, readonly IncomeState[]>> = { open: ["OPEN", "PARTIAL", "OVERDUE"], overdue: ["OVERDUE"], paid: ["PAID"] };
const ORDER = [{ issueDate: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }, { id: "desc" }] as const satisfies Prisma.ExternalIncomeOrderByWithRelationInput[];

export async function listIncomes(orgId: string, raw: IncomeListQuery = {}, now: Date = new Date()): Promise<{ rows: IncomeListItem[]; total: number; limit: number; offset: number }> {
  const f = incomeListQuerySchema.parse(raw);
  const today = berlinDayStart(now, 0);
  const states = STATES[f.status];
  const status = f.status === "draft" ? "DRAFT" : f.status === "discarded" ? "DISCARDED" : states !== undefined ? "CONFIRMED" : { not: "DISCARDED" };
  const issueDate = f.from === undefined && f.to === undefined ? null : { ...(f.from !== undefined ? { gte: berlinDayOfIso(f.from) } : {}), ...(f.to !== undefined ? { lt: berlinDayOfIso(addIsoDays(f.to, 1)) } : {}) };
  const where: Prisma.ExternalIncomeWhereInput = { orgId, status, ...(f.customerId !== undefined ? { customerId: f.customerId } : {}), ...(f.costCenterId !== undefined ? costCenterWhere(f.costCenterId) : {}), ...(issueDate ? { issueDate } : {}), AND: [searchWhere(f.q)] };
  if (states === undefined) {
    const [total, rows] = await Promise.all([
      dbInternal.externalIncome.count({ where }),
      dbInternal.externalIncome.findMany({ where, select: LIST_SELECT, orderBy: [...ORDER], skip: f.offset, take: f.limit }),
    ]);
    return { rows: rows.map((r) => itemOf(r, today)), total, limit: f.limit, offset: f.offset };
  }
  // Der offene Betrag ist nie gespeichert (nur Zahlungen und Korrekturen), deshalb hier rechnen und dann blaettern.
  const all = (await dbInternal.externalIncome.findMany({ where, select: LIST_SELECT, orderBy: [...ORDER] })).map((r) => itemOf(r, today)).filter((r) => states.includes(r.state));
  return { rows: all.slice(f.offset, f.offset + f.limit), total: all.length, limit: f.limit, offset: f.offset };
}

export interface IncomeSummary {
  drafts: number;
  open: { count: number; cents: number };
  overdue: { count: number; cents: number };
}

export async function incomeSummary(orgId: string, now: Date = new Date()): Promise<IncomeSummary> {
  const today = berlinDayStart(now, 0);
  const [drafts, rows] = await Promise.all([
    dbInternal.externalIncome.count({ where: { orgId, status: "DRAFT" } }),
    dbInternal.externalIncome.findMany({ where: { orgId, status: "CONFIRMED", kind: { not: "CREDIT_NOTE" } }, select: { dueDate: true, ...INCOME_OPEN_SELECT } }),
  ]);
  const out: IncomeSummary = { drafts, open: { count: 0, cents: 0 }, overdue: { count: 0, cents: 0 } };
  for (const r of rows) {
    const cents = openOf(r);
    if (cents <= 0) continue;
    out.open.count += 1;
    out.open.cents += cents;
    if (r.dueDate !== null && r.dueDate < today) {
      out.overdue.count += 1;
      out.overdue.cents += cents;
    }
  }
  return out;
}

const DETAIL_SELECT = {
  id: true, kind: true, status: true, number: true, issueDate: true, deliveryDate: true, deliveryEnd: true, dueDate: true, customerId: true, buyerName: true, buyerVatId: true, buyerCountry: true, ossKind: true,
  taxScheme: true, netCents: true, taxCents: true, grossCents: true, description: true, note: true, costCenterId: true, correctsId: true, channel: true, originalFileName: true, originalMime: true, originalSize: true,
  originalSha256: true, suggestionJson: true, confirmedAt: true, confirmedBy: true, createdAt: true, createdBy: true, updatedAt: true,
  customer: { select: { id: true, name: true, city: true, vatId: true } },
  corrects: { select: { id: true, number: true } },
  corrections: { select: { id: true, number: true, status: true, grossCents: true, issueDate: true }, orderBy: { createdAt: "asc" } },
  lines: { select: { taxCategory: true, taxRate: true, netCents: true, taxCents: true }, orderBy: { position: "asc" } },
  payments: {
    select: { id: true, amountCents: true, skontoCents: true, paidAt: true, method: true, note: true, createdAt: true, createdBy: true, reversesPaymentId: true, reversedBy: { select: { id: true } }, bankAssignment: { select: { transactionId: true } } },
    orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  },
} as const satisfies Prisma.ExternalIncomeSelect;

export type IncomeDetailRow = Prisma.ExternalIncomeGetPayload<{ select: typeof DETAIL_SELECT }>;
export interface IncomeDetail extends Omit<IncomeDetailRow, "suggestionJson"> {
  state: IncomeState;
  openCents: number;
  settledCents: number;
  suggestion: ReturnType<typeof parseIncomeSuggestion>;
  /** Stand in der Buchhaltung; null = ohne Buchhaltung oder noch nicht gebucht. */
  posting: { status: string; reasonCode: string | null; journalEntryId: string | null } | null;
}

export async function getIncome(orgId: string, id: string, now: Date = new Date()): Promise<IncomeDetail> {
  const row = await dbInternal.externalIncome.findFirst({ where: { id, orgId }, select: DETAIL_SELECT });
  if (!row) throw new NotFoundError("Einnahme nicht gefunden.");
  const { suggestionJson, ...rest } = row;
  const active = row.payments.filter((p) => p.reversesPaymentId === null && p.reversedBy === null);
  const open = { kind: row.kind, status: row.status, grossCents: row.grossCents, payments: active, corrections: row.corrections.filter((c) => c.status === "CONFIRMED") };
  const openCents = openOf(open);
  const settledCents = settledOf(open);
  const task = await dbInternal.postingTask.findUnique({ where: { orgId_origin_originId: { orgId, origin: "INCOME", originId: id } }, select: { status: true, reasonCode: true, journalEntryId: true } });
  return {
    ...rest,
    state: incomeState({ kind: row.kind, status: row.status, openCents, settledCents, dueDate: row.dueDate }, berlinDayStart(now, 0)),
    openCents,
    settledCents,
    suggestion: parseIncomeSuggestion(suggestionJson),
    posting: task,
  };
}

/** Naechster ungepruefter Entwurf nach dieser Einnahme (in der Reihenfolge des Hochladens, danach wieder von vorn), fuer „Buchen und nächste“. */
export async function nextIncomeDraft(orgId: string, afterId: string | null): Promise<{ id: string | null; remaining: number }> {
  const where: Prisma.ExternalIncomeWhereInput = { orgId, status: "DRAFT", ...(afterId !== null ? { id: { not: afterId } } : {}) };
  const current = afterId === null ? null : await dbInternal.externalIncome.findFirst({ where: { id: afterId, orgId }, select: { createdAt: true } });
  const first = (extra: Prisma.ExternalIncomeWhereInput) => dbInternal.externalIncome.findFirst({ where: { AND: [where, extra] }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true } });
  const later = current === null || afterId === null ? null : await first({ OR: [{ createdAt: { gt: current.createdAt } }, { createdAt: current.createdAt, id: { gt: afterId } }] });
  const [next, remaining] = await Promise.all([later ?? first({}), dbInternal.externalIncome.count({ where })]);
  return { id: next?.id ?? null, remaining };
}

/** Gebuchte Rechnungen, die sich noch korrigieren lassen: offen, ohne Zahlung, keine Einnahme ohne Umsatzsteuer. */
export async function correctableIncomes(orgId: string): Promise<{ id: string; number: string | null; partner: string | null; issueDate: Date | null; openCents: number; taxScheme: string; customerId: string | null; buyerCountry: string | null; ossKind: string | null }[]> {
  const rows = await dbInternal.externalIncome.findMany({
    where: { orgId, status: "CONFIRMED", kind: { not: "CREDIT_NOTE" }, taxScheme: { not: "NONE" } },
    select: { ...LIST_SELECT, buyerCountry: true, ossKind: true },
    orderBy: [...ORDER],
  });
  return rows.flatMap((r) => (r.taxScheme === null || r.payments.length > 0 || openOf(r) <= 0 ? [] : [{ id: r.id, number: r.number, partner: r.buyerName ?? r.customer?.name ?? null, issueDate: r.issueDate, openCents: openOf(r), taxScheme: r.taxScheme, customerId: r.customerId, buyerCountry: r.buyerCountry, ossKind: r.ossKind }])).slice(0, 100);
}

export interface IncomeBankHit {
  transactionId: string;
  bookingDate: Date;
  amountCents: number;
  allocatedCents: number;
  counterpartyName: string | null;
  remittance: string;
  /** Betrag, der dieser Einnahme zugeordnet wuerde. */
  paymentCents: number;
  sure: boolean;
}

const BANK_CANDIDATES = 500;

/** Offene Geldeingaenge, die zu dieser Einnahme passen (Nummer, Name oder gleicher Betrag), beste zuerst. */
export async function bankHitsForIncome(orgId: string, incomeId: string, openCents: number, max = 5): Promise<IncomeBankHit[]> {
  if (openCents <= 0) return [];
  const txs = await dbInternal.bankTransaction.findMany({
    where: { orgId, status: { in: ["OPEN", "PARTIAL"] }, direction: "CRDT", kind: "REGULAR", currency: "EUR" },
    orderBy: [{ bookingDate: "desc" }, { id: "desc" }],
    take: BANK_CANDIDATES,
    select: { id: true, bookingDate: true, amountCents: true, allocatedCents: true, counterpartyName: true, remittance: true },
  });
  const suggestions = await incomeSuggestionsForPage(orgId, txs.map((t) => t.id), incomeId);
  return txs
    .flatMap((t) => {
      const s = suggestions.get(t.id)?.[0];
      const rest = t.amountCents - t.allocatedCents;
      if (s === undefined && rest !== openCents) return [];
      return [{ score: s?.score ?? 0, hit: { transactionId: t.id, bookingDate: t.bookingDate, amountCents: t.amountCents, allocatedCents: t.allocatedCents, counterpartyName: t.counterpartyName, remittance: t.remittance, paymentCents: Math.min(rest, openCents), sure: s?.confidence === "SICHER" } }];
    })
    .sort((a, b) => b.score - a.score || b.hit.bookingDate.getTime() - a.hit.bookingDate.getTime())
    .slice(0, max)
    .map((x) => x.hit);
}

/** Moegliche Dubletten einer gespeicherten Einnahme (Warnung in der Maske, REST). */
export async function incomeConflicts(orgId: string, id: string): Promise<IncomeConflict[]> {
  const row = await dbInternal.externalIncome.findFirst({ where: { id, orgId }, select: { id: true, kind: true, number: true, issueDate: true, customerId: true, buyerName: true, description: true, grossCents: true, customer: { select: { name: true } } } });
  if (!row) throw new NotFoundError("Einnahme nicht gefunden.");
  return findIncomeConflicts(dbInternal, orgId, { ...row, buyerName: row.buyerName ?? row.customer?.name ?? null });
}
