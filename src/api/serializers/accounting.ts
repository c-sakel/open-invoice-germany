/**
 * Serialisierer der lesenden Buchhaltungsressourcen (`/api/v1/Accounting/*`). Geld nur als Integer-Cent,
 * Tage als reines Datum (Berliner Kalendertag), Zeitstempel ISO 8601. Keine Umgebungswerte, keine Kundenklartexte.
 */
import "../openapi-zod-init"; // MUSS vor jedem z.object()-Aufruf hier stehen
import { z } from "zod";
import { iso } from "./common";
import { berlinDateKey } from "@/lib/berlin-time";
import type { AccountingStatus } from "@/domain/accounting/settings";
import type { TimelinessGroup, TimelinessView } from "@/domain/accounting/timeliness";
import type { JournalEntryView } from "@/domain/accounting/journal/read";
import type { BookingCategoryView, LedgerAccountView, PostingTaskView } from "@/domain/accounting/lists";

function serializeTimelinessGroup(g: TimelinessGroup) {
  return { count: g.count, oldest: g.oldest.map((i) => ({ id: i.id, date: berlinDateKey(i.date), amountCents: i.amountCents })) };
}

export function serializeTimeliness(t: TimelinessView) {
  return {
    enabled: t.enabled,
    days: t.days,
    unbookedDocuments: serializeTimelinessGroup(t.unbookedDocuments),
    openTasks: serializeTimelinessGroup(t.openTasks),
    openBankTransactions: serializeTimelinessGroup(t.openBankTransactions),
    bankDays: t.bankDays,
    cashNotCurrent: t.cashNotCurrent.map((c) => ({ cashBookId: c.cashBookId, name: c.name, lastEntryDate: c.lastEntryDate, ageDays: c.ageDays })),
    negativeCashDays: { count: t.negativeCashDays.count, books: t.negativeCashDays.books.map((b) => ({ cashBookId: b.cashBookId, name: b.name, days: b.days })) },
  };
}

const timelinessGroupSchema = z.object({
  count: z.number().int(),
  oldest: z.array(z.object({ id: z.string(), date: z.string().describe("Eingangsdatum bzw. Anlagetag (Berliner Tag)."), amountCents: z.number().int().nullable() })).describe("Die ältesten bis zu 20."),
});

export function serializeAccountingStatus(s: AccountingStatus, timeliness?: TimelinessView) {
  return {
    objectName: "AccountingStatus" as const,
    setUp: s.settings.setupCompletedAt !== null,
    enabled: s.settings.enabled,
    chart: s.settings.chart,
    bookkeepingStart: s.settings.bookkeepingStart ? berlinDateKey(s.settings.bookkeepingStart) : null,
    vatPeriod: s.settings.vatPeriod,
    permanentExtension: s.settings.permanentExtension,
    creditorMode: s.settings.creditorMode,
    setupCompletedAt: iso(s.settings.setupCompletedAt),
    enabledAt: iso(s.settings.enabledAt),
    years: s.years.map((y) => ({
      year: y.year,
      taxation: y.taxation,
      completeness: y.completeness,
      completenessConfirmedAt: iso(y.completenessConfirmedAt),
    })),
    missingAccounts: {
      system: s.missingAccounts.system.length,
      optional: s.missingAccounts.optional.length,
      datev: s.missingAccounts.datev.length,
      numberTaken: s.missingAccounts.numberTaken.length,
    },
    tasks: { PENDING: s.tasks.PENDING, POSTED: s.tasks.POSTED, BLOCKED: s.tasks.BLOCKED, SKIPPED: s.tasks.SKIPPED },
    ...(timeliness ? { timeliness: serializeTimeliness(timeliness) } : {}),
  };
}

export const accountingStatusSchema = z.object({
  objectName: z.literal("AccountingStatus"),
  setUp: z.boolean().describe("Die Einrichtung ist abgeschlossen."),
  enabled: z.boolean().describe("Die Buchhaltung ist eingeschaltet (Buchungsaufgaben werden verarbeitet)."),
  chart: z.string().nullable().describe("SKR03 oder SKR04."),
  bookkeepingStart: z.string().nullable().describe("Buchführungsbeginn (Berliner Tag, JJJJ-MM-TT)."),
  vatPeriod: z.string(),
  permanentExtension: z.boolean(),
  creditorMode: z.string(),
  setupCompletedAt: z.string().nullable(),
  enabledAt: z.string().nullable(),
  years: z.array(
    z.object({
      year: z.number().int(),
      taxation: z.string().describe("SOLL oder IST."),
      completeness: z.string().describe("COMPLETE oder PARTIAL."),
      completenessConfirmedAt: z.string().nullable(),
    }),
  ),
  missingAccounts: z
    .object({
      system: z.number().int(),
      optional: z.number().int(),
      datev: z.number().int(),
      numberTaken: z.number().int(),
    })
    .describe("Anzahl noch fehlender Pflicht- und optionaler Konten."),
  tasks: z
    .object({ PENDING: z.number().int(), POSTED: z.number().int(), BLOCKED: z.number().int(), SKIPPED: z.number().int() })
    .describe("Buchungsaufgaben je Status."),
  timeliness: z
    .object({
      enabled: z.boolean(),
      days: z.number().int().describe("Zeitnahe Buchung: Belege und Aufgaben, die älter sind, werden gemeldet."),
      unbookedDocuments: timelinessGroupSchema,
      openTasks: timelinessGroupSchema,
      openBankTransactions: timelinessGroupSchema.describe("Offene Bankumsätze (EUR, noch nicht zugeordnet); Betrag = offener Rest, Gutschrift +, Belastung -."),
      bankDays: z.number().int().describe("Bankumsätze, die älter sind, werden gemeldet (Berliner Tage)."),
      cashNotCurrent: z
        .array(z.object({ cashBookId: z.string(), name: z.string(), lastEntryDate: z.string(), ageDays: z.number().int() }))
        .describe("Aktive Kassenbücher, deren letzter Eintrag nicht von heute oder gestern ist."),
      negativeCashDays: z
        .object({ count: z.number().int(), books: z.array(z.object({ cashBookId: z.string(), name: z.string(), days: z.array(z.string()).describe("Die ersten 20 Tage (JJJJ-MM-TT).") })) })
        .describe("Tage mit negativem Tagesendbestand je Kassenbuch (Hinweis, § 146 AO)."),
    })
    .optional()
    .describe("Hinweis zur Zeitnähe (§ 146 Abs. 1 AO); reiner Hinweis, keine Sperre."),
});

export function serializeJournalEntry(e: JournalEntryView) {
  return {
    objectName: "JournalEntry" as const,
    id: e.id,
    fiscalYear: e.fiscalYear,
    seq: e.seq,
    number: `${e.seq}/${e.fiscalYear}`,
    documentDate: berlinDateKey(e.documentDate),
    bookingDate: berlinDateKey(e.bookingDate),
    text: e.text,
    origin: e.origin,
    originId: e.originId,
    reversesEntryId: e.reversesEntryId,
    reversedById: e.reversedById,
    reason: e.reason,
    actor: e.actor,
    contentSha256: e.contentSha256,
    totalCents: e.totalCents,
    createdAt: iso(e.createdAt),
    lines: e.lines.map((l) => ({
      lineNo: l.lineNo,
      accountNumber: l.accountNumber,
      side: l.side,
      amountCents: l.amountCents,
      taxCode: l.taxCode,
      vatKz: l.vatKz,
      vatBaseCents: l.vatBaseCents,
      categoryKey: l.categoryKey,
      euerKey: l.euerKey,
      deductibleBasisPoints: l.deductibleBasisPoints,
      settlesEntryId: l.settlesEntryId,
      customerId: l.customerId,
      text: l.text,
    })),
  };
}

export const journalLineSchema = z.object({
  lineNo: z.number().int(),
  accountNumber: z.number().int(),
  side: z.string().describe("D = Soll, C = Haben."),
  amountCents: z.number().int(),
  taxCode: z.string().nullable(),
  vatKz: z.string().nullable().describe("Kennzahl der Umsatzsteuer-Voranmeldung."),
  vatBaseCents: z.number().int().nullable().describe("Bemessungsgrundlage, vorzeichenbehaftet."),
  categoryKey: z.string().nullable(),
  euerKey: z.string().nullable(),
  deductibleBasisPoints: z.number().int(),
  settlesEntryId: z.string().nullable(),
  customerId: z.string().nullable(),
  text: z.string().nullable(),
});

export const journalEntrySchema = z.object({
  objectName: z.literal("JournalEntry"),
  id: z.string(),
  fiscalYear: z.number().int(),
  seq: z.number().int(),
  number: z.string().describe("Buchungsnummer Nummer/Jahr."),
  documentDate: z.string(),
  bookingDate: z.string(),
  text: z.string(),
  origin: z.string().describe("INVOICE | PAYMENT | TAX_TRANSFER | IMPORT | INCOMING | INCOMING_PAYMENT | BANK | CASH | ASSET | MANUAL | INCOME | INCOME_PAYMENT."),
  originId: z.string().nullable().describe("Herkunftsverweis (Id des Vorgangs)."),
  reversesEntryId: z.string().nullable(),
  reversedById: z.string().nullable(),
  reason: z.string().nullable(),
  actor: z.string(),
  contentSha256: z.string(),
  totalCents: z.number().int().describe("Summe der Soll-Zeilen."),
  createdAt: z.string().nullable(),
  lines: z.array(journalLineSchema),
});

export function serializeLedgerAccount(a: LedgerAccountView) {
  return {
    objectName: "LedgerAccount" as const,
    id: a.id,
    number: a.number,
    name: a.name,
    kind: a.kind,
    systemKey: a.systemKey,
    defaultTaxCode: a.defaultTaxCode,
    euerKey: a.euerKey,
    system: a.system,
    archived: a.archived,
  };
}

export const ledgerAccountSchema = z.object({
  objectName: z.literal("LedgerAccount"),
  id: z.string(),
  number: z.number().int(),
  name: z.string(),
  kind: z.string().describe("ASSET | LIABILITY | EQUITY | REVENUE | EXPENSE | TAX | PRIVATE | MONEY."),
  systemKey: z.string().nullable(),
  defaultTaxCode: z.string().nullable(),
  euerKey: z.string().nullable(),
  system: z.boolean(),
  archived: z.boolean(),
});

export function serializeBookingCategory(c: BookingCategoryView) {
  return {
    objectName: "BookingCategory" as const,
    id: c.id,
    key: c.key,
    name: c.name,
    direction: c.direction,
    accountNumber: c.accountNumber,
    defaultTaxCode: c.defaultTaxCode,
    deductibleBasisPoints: c.deductibleBasisPoints,
    receiptRequired: c.receiptRequired,
    recurring: c.recurring,
    system: c.system,
    archived: c.archived,
  };
}

export const bookingCategorySchema = z.object({
  objectName: z.literal("BookingCategory"),
  id: z.string(),
  key: z.string(),
  name: z.string(),
  direction: z.string().describe("INCOME | EXPENSE | PRIVATE | TRANSFER | TAX | ASSET."),
  accountNumber: z.number().int().nullable(),
  defaultTaxCode: z.string().nullable(),
  deductibleBasisPoints: z.number().int(),
  receiptRequired: z.boolean(),
  recurring: z.boolean(),
  system: z.boolean(),
  archived: z.boolean(),
});

export function serializePostingTask(t: PostingTaskView) {
  return {
    objectName: "PostingTask" as const,
    id: t.id,
    origin: t.origin,
    originId: t.originId,
    status: t.status,
    reasonCode: t.reasonCode,
    reasonText: t.reasonText,
    attempts: t.attempts,
    journalEntryId: t.journalEntryId,
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.updatedAt),
    postedAt: iso(t.postedAt),
  };
}

export const postingTaskSchema = z.object({
  objectName: z.literal("PostingTask"),
  id: z.string(),
  origin: z.string().describe("INVOICE | PAYMENT | INCOME | INCOME_PAYMENT."),
  originId: z.string(),
  status: z.string().describe("PENDING | POSTED | BLOCKED | SKIPPED."),
  reasonCode: z.string().nullable().describe("Fester Grundcode bei BLOCKED oder SKIPPED."),
  reasonText: z.string().nullable().describe("Fester Grundtext (eine Zeile, nie ein Stacktrace)."),
  attempts: z.number().int(),
  journalEntryId: z.string().nullable(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
  postedAt: z.string().nullable(),
});
