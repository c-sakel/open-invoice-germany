/**
 * "Als Naechstes" auf der Startseite: nur Punkte mit Handlungsbedarf, je Punkt eine Anzahl. Rein lesend, je Firma, als
 * Zaehlabfragen statt voller Listen. Ohne eingeschaltete Buchhaltung bleiben nur die Punkte, die ohne sie gelten
 * (Belege pruefen statt buchen, Zahlungseingaenge, Rechnungen).
 */
import type { Prisma } from "@/generated/prisma/client";
import { incomeSummary } from "@/domain/income/read";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { countMissingReceipts } from "@/domain/accounting/bank/receipts";
import { listCashBooks } from "@/domain/accounting/cash/read";
import { CASH_ACTIVE_DAYS, CASH_CURRENT_DAYS } from "@/domain/accounting/constants";
import { openVatReturns, type OpenVatReturn } from "@/domain/accounting/report/vat/open-returns";
import { openOssReturns, type OpenOssReturn } from "@/domain/oss/report";
import { invoiceStatusWhere } from "@/domain/invoice/list";
import { expenseTodos, listExpenses } from "@/domain/expense/overview";

export type TodoKey =
  | "RECEIPTS_BOOK"
  | "RECEIPTS_CHECK"
  | "MAILBOX"
  | "PAYMENTS"
  | "PAYMENT_RETURNS"
  | "MISSING_RECEIPTS"
  | "CLARIFY"
  | "AUDIT"
  | "EXPENSE_MISSING"
  | "EXPENSE_REMINDER"
  | "INVOICES_OVERDUE"
  | "INVOICE_DRAFTS"
  | "INCOMES_CHECK"
  | "INCOMES_OVERDUE"
  | "CASH"
  | "VAT_RETURN"
  | "OSS_RETURN";

export interface TodoCashBook {
  id: string;
  name: string;
  balanceCents: number;
  /** Berliner Tag des letzten Eintrags. */
  lastEntryDay: string;
}

export interface TodoItem {
  key: TodoKey;
  count: number;
  /** Nur VAT_RETURN: die Meldung mit der aeltesten Frist. */
  vat?: OpenVatReturn;
  /** Nur OSS_RETURN: die Meldung mit der aeltesten Frist. */
  oss?: OpenOssReturn;
  /** Nur CASH: das erste betroffene Kassenbuch. */
  cash?: TodoCashBook;
}

const DAY_MS = 86_400_000;
/** So viele Tage vor der Frist steht eine Steuermeldung oben, vorher am Ende der Liste. */
export const VAT_URGENT_DAYS = 14;

/**
 * Benutzte Kassenbuecher mit negativem Bestand oder ohne Eintrag und Kassensturz seit mehr als einem Tag (gleiche Grenzen
 * wie der Zeitnaehe-Hinweis). Ein Kassensturz genuegt: an Tagen ohne Bargeldbewegung gibt es sonst nichts zu erledigen.
 */
export async function cashBooksToCheck(orgId: string, now: Date): Promise<TodoCashBook[]> {
  const books = (await listCashBooks(orgId)).filter((b) => !b.archived);
  const today = Date.parse(berlinDateKey(now));
  const out: TodoCashBook[] = [];
  for (const b of books) {
    const where = { orgId, cashBookId: b.id };
    const [last, counted] = await Promise.all([
      dbInternal.cashEntry.findFirst({ where, orderBy: [{ entryDate: "desc" }, { seq: "desc" }], select: { entryDate: true } }),
      dbInternal.cashCount.findFirst({ where, orderBy: { countDate: "desc" }, select: { countDate: true } }),
    ]);
    if (!last) continue;
    const lastEntryDay = berlinDateKey(last.entryDate);
    const lastDay = counted && counted.countDate > last.entryDate ? berlinDateKey(counted.countDate) : lastEntryDay;
    const age = Math.round((today - Date.parse(lastDay)) / DAY_MS);
    if (b.balanceCents < 0 || (age > CASH_CURRENT_DAYS && age <= CASH_ACTIVE_DAYS)) out.push({ id: b.id, name: b.name, balanceCents: b.balanceCents, lastEntryDay });
  }
  return out;
}

/** Buchhaltung eingeschaltet und eingerichtet? `start` = Buchfuehrungsbeginn (nur dann). */
export async function accountingScope(orgId: string): Promise<{ on: boolean; start: Date | null }> {
  const settings = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true, bookkeepingStart: true } });
  const on = settings?.enabled === true && settings.setupCompletedAt !== null;
  return { on, start: on ? settings.bookkeepingStart : null };
}

const RECEIPT_WHERE = { docType: { not: "OTHER" }, duplicateOfId: null } satisfies Prisma.IncomingInvoiceWhereInput;

/** Belege, die noch zu buchen sind. Vor dem Buchfuehrungsbeginn muss nichts gebucht werden; ohne Belegdatum zaehlt der Eingang. */
export const receiptsToBookWhere = (orgId: string, start: Date | null): Prisma.IncomingInvoiceWhereInput => ({
  ...RECEIPT_WHERE,
  orgId,
  bookedEntryId: null,
  status: { not: "REJECTED" },
  ...(start ? { OR: [{ issueDate: { gte: start } }, { issueDate: null, receivedAt: { gte: start } }] } : {}),
});

/** Ohne Buchhaltung: neue Belege, die noch niemand geprueft hat. */
export const receiptsToCheckWhere = (orgId: string): Prisma.IncomingInvoiceWhereInput => ({ ...RECEIPT_WHERE, orgId, status: "NEW" });

/** Bankumsaetze ohne (vollstaendige) Zuordnung; ohne Buchhaltung nur Zahlungseingaenge. Buchungstage der Bank sind Kalendertage als UTC-Mitternacht. */
export const paymentsToAssignWhere = (orgId: string, { on, start }: { on: boolean; start: Date | null }): Prisma.BankTransactionWhereInput => ({
  orgId,
  status: { in: ["OPEN", "PARTIAL"] },
  ...(on ? {} : { direction: "CRDT" }),
  ...(start ? { bookingDate: { gte: new Date(`${berlinDateKey(start)}T00:00:00.000Z`) } } : {}),
});

export async function dashboardTodo(orgId: string, now: Date = new Date()): Promise<TodoItem[]> {
  const scope = await accountingScope(orgId);
  const accounting = scope.on;

  const [toBook, toCheck, mailbox, payments, returns, missing, clarify, overdue, drafts, cash, vat, expenses, incomes, oss] = await Promise.all([
    accounting ? dbInternal.incomingInvoice.count({ where: receiptsToBookWhere(orgId, scope.start) }) : 0,
    accounting ? 0 : dbInternal.incomingInvoice.count({ where: receiptsToCheckWhere(orgId) }),
    dbInternal.inboundMailAttachment.count({ where: { orgId, status: "INBOX" } }),
    dbInternal.bankTransaction.count({ where: paymentsToAssignWhere(orgId, scope) }),
    dbInternal.bankTransaction.count({ where: { orgId, status: "RETURN" } }),
    accounting ? countMissingReceipts(orgId, 0, now) : 0,
    accounting ? dbInternal.postingTask.count({ where: { orgId, status: "BLOCKED" } }) : 0,
    dbInternal.invoice.count({ where: { AND: [{ orgId }, invoiceStatusWhere("overdue", now) ?? {}] } }),
    dbInternal.invoice.count({ where: { orgId, status: "DRAFT" } }),
    accounting ? cashBooksToCheck(orgId, now) : [],
    accounting ? openVatReturns(orgId, now) : [],
    listExpenses(orgId, now).then(expenseTodos),
    incomeSummary(orgId, now),
    openOssReturns(orgId, now),
  ]);

  const urgent = (due: string | undefined): boolean => due !== undefined && Date.parse(due) - Date.parse(berlinDateKey(now)) <= VAT_URGENT_DAYS * DAY_MS;
  // Steuermeldungen: kurz vor der Frist ganz oben, vorher am Ende der Liste.
  const taxes: { item: TodoItem; first: boolean }[] = [
    { item: { key: "VAT_RETURN", count: vat.length, vat: vat[0] }, first: urgent(vat[0]?.due) },
    { item: { key: "OSS_RETURN", count: oss.length, oss: oss[0] }, first: urgent(oss[0]?.due) },
  ];
  const rest: TodoItem[] = [
    { key: "RECEIPTS_BOOK", count: toBook },
    { key: "RECEIPTS_CHECK", count: toCheck },
    { key: "MAILBOX", count: mailbox },
    { key: "PAYMENTS", count: payments },
    { key: "PAYMENT_RETURNS", count: returns },
    { key: "MISSING_RECEIPTS", count: missing },
    { key: "CLARIFY", count: clarify },
    { key: "EXPENSE_MISSING", count: expenses.missing.length },
    { key: "EXPENSE_REMINDER", count: expenses.reminders.length },
    { key: "INVOICES_OVERDUE", count: overdue },
    { key: "INCOMES_OVERDUE", count: incomes.overdue.count },
    { key: "INVOICE_DRAFTS", count: drafts },
    { key: "INCOMES_CHECK", count: incomes.drafts },
    { key: "CASH", count: cash.length, cash: cash[0] },
  ];
  const taxItems = (first: boolean): TodoItem[] => taxes.filter((t) => t.first === first).map((t) => t.item);
  return [...taxItems(true), ...rest, ...taxItems(false)].filter((i) => i.count > 0);
}
