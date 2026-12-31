/**
 * Hinweise zur Zeitnaehe (§ 146 Abs. 1 AO): ungebuchte Eingangsbelege und liegengebliebene Buchungsaufgaben,
 * die aelter als `TIMELINESS_DAYS` sind, offene Bankumsaetze (OPEN/PARTIAL, EUR, ab Buchfuehrungsbeginn) aelter als
 * `BANK_TIMELINESS_DAYS` nach Berliner Kalendertagen, Kassenbuecher mit Eintraegen in den letzten `CASH_ACTIVE_DAYS` Tagen,
 * deren letzter Eintrag mehr als `CASH_CURRENT_DAYS` Tag(e) zurueckliegt, und Tage mit negativem Kassenbestand.
 * Reiner Hinweis, keine Sperre. Ohne eingeschaltete Buchhaltung leer.
 * Je Gruppe die Zahl und die aeltesten 20 (Id, Datum, Betrag); nie Notizen, Gegenseiten oder Freitexte.
 */
import { incomeRefs } from "@/domain/income/refs";
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { BANK_TIMELINESS_DAYS, CASH_ACTIVE_DAYS, CASH_CURRENT_DAYS, TIMELINESS_DAYS } from "./constants";

export const TIMELINESS_OLDEST = 20;

export interface TimelinessItem {
  id: string;
  /** Eingangsdatum des Belegs bzw. Anlagezeitpunkt der Aufgabe. */
  date: Date;
  /** Betrag in Cent (Brutto bzw. Zahlbetrag); null, wenn unbekannt. */
  amountCents: number | null;
}

export interface TimelinessGroup {
  count: number;
  oldest: TimelinessItem[];
}

export interface CashNotCurrent {
  cashBookId: string;
  name: string;
  /** Berliner Tag des letzten Eintrags (JJJJ-MM-TT). */
  lastEntryDate: string;
  ageDays: number;
}

export interface NegativeCashDays {
  /** Zahl der Tage mit negativem Tagesendbestand ueber alle Kassenbuecher. */
  count: number;
  /** Je Kassenbuch die ersten 20 Tage (aufsteigend, JJJJ-MM-TT). */
  books: { cashBookId: string; name: string; days: string[] }[];
}

export interface TimelinessView {
  enabled: boolean;
  days: number;
  unbookedDocuments: TimelinessGroup;
  openTasks: TimelinessGroup;
  /** Offene Bankumsaetze (Datum = Buchungstag, Betrag = offener Rest, Gutschrift +, Belastung -). */
  openBankTransactions: TimelinessGroup;
  bankDays: number;
  cashNotCurrent: CashNotCurrent[];
  negativeCashDays: NegativeCashDays;
}

const EMPTY: TimelinessGroup = { count: 0, oldest: [] };
const DAY_MS = 86_400_000;

function dayNumber(iso: string): number {
  return Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / DAY_MS;
}

function addDaysIso(iso: string, days: number): string {
  return new Date((dayNumber(iso) + days) * DAY_MS).toISOString().slice(0, 10);
}

const LINE_PAGE = 2000;
/** Rueckblick (Tage) fuer negative Kassenbestaende. */
const CASH_NEGATIVE_LOOKBACK_DAYS = 90;

async function openBankTransactions(orgId: string, today: string, start: Date | null): Promise<TimelinessGroup> {
  // Buchungstage sind UTC-Mitternacht; "aelter als 10 Tage": Buchungstag <= heute - 11 Tage (Berliner Kalendertag).
  const lastDay = addDaysIso(today, -(BANK_TIMELINESS_DAYS + 1));
  const startDay = start ? berlinDateKey(start) : null;
  const where = {
    orgId,
    kind: "REGULAR",
    currency: "EUR",
    status: { in: ["OPEN", "PARTIAL"] },
    bookingDate: { lte: new Date(`${lastDay}T00:00:00.000Z`), ...(startDay ? { gte: new Date(`${startDay}T00:00:00.000Z`) } : {}) },
  };
  const [count, rows] = await Promise.all([
    dbInternal.bankTransaction.count({ where }),
    dbInternal.bankTransaction.findMany({
      where,
      orderBy: [{ bookingDate: "asc" }, { id: "asc" }],
      take: TIMELINESS_OLDEST,
      select: { id: true, bookingDate: true, amountCents: true, allocatedCents: true, direction: true },
    }),
  ]);
  return {
    count,
    oldest: rows.map((r) => {
      const rest = r.amountCents - r.allocatedCents;
      return { id: r.id, date: r.bookingDate, amountCents: r.direction === "DBIT" ? -rest : rest };
    }),
  };
}

async function cashTimeliness(orgId: string, today: string): Promise<{ notCurrent: CashNotCurrent[]; negative: NegativeCashDays }> {
  const books = await dbInternal.cashBook.findMany({
    where: { orgId, archived: false },
    orderBy: { name: "asc" },
    select: { id: true, name: true, ledgerAccountId: true },
  });
  const lookbackStart = addDaysIso(today, -CASH_NEGATIVE_LOOKBACK_DAYS);
  const notCurrent: CashNotCurrent[] = [];
  const negative: NegativeCashDays = { count: 0, books: [] };
  for (const b of books) {
    const last = await dbInternal.cashEntry.findFirst({ where: { orgId, cashBookId: b.id }, orderBy: [{ entryDate: "desc" }, { seq: "desc" }], select: { entryDate: true } });
    if (last) {
      const lastDay = berlinDateKey(last.entryDate);
      const age = dayNumber(today) - dayNumber(lastDay);
      if (age <= CASH_ACTIVE_DAYS && age > CASH_CURRENT_DAYS) notCurrent.push({ cashBookId: b.id, name: b.name, lastEntryDate: lastDay, ageDays: age });
    }
    // Tagesendbestand je Berliner Tag im Rueckblick: Anfangsbestand per Datenbank-Aggregat (Soll minus Haben vor dem Fenster),
    // danach nur die Zeilen des Fensters (Bestand ist der Journalsaldo des Kassenkontos).
    const windowStart = berlinMidnight(Number(lookbackStart.slice(0, 4)), Number(lookbackStart.slice(5, 7)), Number(lookbackStart.slice(8, 10)));
    const side = (sd: "D" | "C") =>
      dbInternal.journalLine.aggregate({ where: { orgId, ledgerAccountId: b.ledgerAccountId, side: sd, entry: { bookingDate: { lt: windowStart } } }, _sum: { amountCents: true } });
    const [openD, openC] = await Promise.all([side("D"), side("C")]);
    const perDay = new Map<string, number>();
    let cursor: string | undefined;
    for (;;) {
      const page = await dbInternal.journalLine.findMany({
        where: { orgId, ledgerAccountId: b.ledgerAccountId, entry: { bookingDate: { gte: windowStart } } },
        orderBy: { id: "asc" },
        take: LINE_PAGE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: { id: true, side: true, amountCents: true, entry: { select: { bookingDate: true } } },
      });
      if (page.length === 0) break;
      cursor = page[page.length - 1].id;
      for (const l of page) {
        const day = berlinDateKey(l.entry.bookingDate);
        perDay.set(day, (perDay.get(day) ?? 0) + (l.side === "D" ? l.amountCents : -l.amountCents));
      }
      if (page.length < LINE_PAGE) break;
    }
    const days: string[] = [];
    let balance = (openD._sum.amountCents ?? 0) - (openC._sum.amountCents ?? 0);
    for (const day of [...perDay.keys()].sort()) {
      balance += perDay.get(day) ?? 0;
      if (balance < 0) days.push(day);
    }
    if (days.length > 0) {
      negative.count += days.length;
      negative.books.push({ cashBookId: b.id, name: b.name, days: days.slice(0, TIMELINESS_OLDEST) });
    }
  }
  return { notCurrent, negative };
}

async function taskAmounts(orgId: string, tasks: { origin: string; originId: string }[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const invoiceIds = tasks.filter((t) => t.origin === "INVOICE").map((t) => t.originId);
  const paymentIds = tasks.filter((t) => t.origin === "PAYMENT").map((t) => t.originId);
  if (invoiceIds.length > 0) {
    const rows = await dbInternal.invoice.findMany({ where: { orgId, id: { in: invoiceIds } }, select: { id: true, grossTotalCents: true } });
    for (const r of rows) out.set(`INVOICE:${r.id}`, r.grossTotalCents);
  }
  if (paymentIds.length > 0) {
    const rows = await dbInternal.payment.findMany({ where: { invoice: { orgId }, id: { in: paymentIds } }, select: { id: true, amountCents: true } });
    for (const r of rows) out.set(`PAYMENT:${r.id}`, r.amountCents);
  }
  const incomeIds = tasks.filter((t) => t.origin === "INCOME" || t.origin === "INCOME_PAYMENT").map((t) => t.originId);
  if (incomeIds.length > 0) for (const [id, r] of await incomeRefs(dbInternal, orgId, incomeIds)) out.set(`${r.origin}:${id}`, r.amountCents);
  return out;
}

export async function getTimeliness(orgId: string, opts: { now: Date }): Promise<TimelinessView> {
  const settings = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, bookkeepingStart: true } });
  if (!settings?.enabled) {
    return {
      enabled: false,
      days: TIMELINESS_DAYS,
      unbookedDocuments: EMPTY,
      openTasks: EMPTY,
      openBankTransactions: EMPTY,
      bankDays: BANK_TIMELINESS_DAYS,
      cashNotCurrent: [],
      negativeCashDays: { count: 0, books: [] },
    };
  }
  // "Aelter als 10 Tage" nach Berliner Kalendertagen: Eingang vor Mitternacht (Berlin) von heute - 10 Tage.
  const today = berlinParts(opts.now);
  const cutoff = berlinMidnight(today.year, today.month, today.day - TIMELINESS_DAYS);
  // Vor dem Buchfuehrungsbeginn muss nichts gebucht werden.
  const start = settings.bookkeepingStart;

  const docWhere = {
    orgId,
    bookedEntryId: null,
    docType: { not: "OTHER" },
    status: { not: "REJECTED" },
    duplicateOfId: null,
    receivedAt: { lt: cutoff, ...(start ? { gte: start } : {}) },
  };
  const [docCount, docs] = await Promise.all([
    dbInternal.incomingInvoice.count({ where: docWhere }),
    dbInternal.incomingInvoice.findMany({
      where: docWhere,
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
      take: TIMELINESS_OLDEST,
      select: { id: true, receivedAt: true, grossCents: true, payableCents: true },
    }),
  ]);

  const taskWhere = { orgId, status: { in: ["PENDING", "BLOCKED"] }, createdAt: { lt: cutoff, ...(start ? { gte: start } : {}) } };
  const [taskCount, tasks] = await Promise.all([
    dbInternal.postingTask.count({ where: taskWhere }),
    dbInternal.postingTask.findMany({
      where: taskWhere,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: TIMELINESS_OLDEST,
      select: { id: true, origin: true, originId: true, createdAt: true },
    }),
  ]);
  const amounts = await taskAmounts(orgId, tasks);
  const todayKey = berlinDateKey(opts.now);
  const bank = await openBankTransactions(orgId, todayKey, start);
  const cash = await cashTimeliness(orgId, todayKey);

  return {
    enabled: true,
    days: TIMELINESS_DAYS,
    unbookedDocuments: {
      count: docCount,
      oldest: docs.map((d) => ({ id: d.id, date: d.receivedAt, amountCents: d.payableCents ?? d.grossCents })),
    },
    openTasks: {
      count: taskCount,
      oldest: tasks.map((t) => ({ id: t.id, date: t.createdAt, amountCents: amounts.get(`${t.origin}:${t.originId}`) ?? null })),
    },
    openBankTransactions: bank,
    bankDays: BANK_TIMELINESS_DAYS,
    cashNotCurrent: cash.notCurrent,
    negativeCashDays: cash.negative,
  };
}
