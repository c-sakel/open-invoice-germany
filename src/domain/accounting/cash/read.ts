/**
 * Kassenbuch lesen: Bestand ist der Journalsaldo des Kassenkontos (eine Wahrheit, inklusive Eröffnung und Barzahlungen
 * aus Rechnungen). `assertCashRunningWithinTx` prüft vor einer Bewegung, dass die Kasse ab dem Eintragstag an keinem Tag
 * negativ wird (§ 146 AO, `CASH_NEGATIVE` mit Tag). `listCashBook` zeigt alle Journalzeilen des Kassenkontos je Monat mit
 * laufendem Bestand. Nur lesend (außer den Prüfhelfern, die in der Transaktion des Schreibpfads laufen).
 */
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinMidnight } from "@/lib/berlin-time";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "../errors";
import { assertBookableWithinTx } from "../journal/bookable";
import { planDay } from "../posting/bank";
import { cashRunningCheck, type CashDailyDelta } from "../posting/cash";
import { CASH_BOOK_NOTICE, CASH_BOOK_NOT_FOUND, CASH_DETAIL } from "./texts";

type Tx = Prisma.TransactionClient;

/** Journalsaldo (Soll − Haben) des Kontos für alle Buchungen mit Buchungsdatum vor `before` (UTC-Zeitpunkt). */
export async function cashBalanceBeforeWithinTx(tx: Tx, orgId: string, ledgerAccountId: string, before: Date): Promise<number> {
  const where = (side: "D" | "C"): Prisma.JournalLineWhereInput => ({ orgId, ledgerAccountId, side, entry: { bookingDate: { lt: before } } });
  const [d, c] = await Promise.all([
    tx.journalLine.aggregate({ where: where("D"), _sum: { amountCents: true } }),
    tx.journalLine.aggregate({ where: where("C"), _sum: { amountCents: true } }),
  ]);
  return (d._sum.amountCents ?? 0) - (c._sum.amountCents ?? 0);
}

/** Bestand am Ende des Berliner Kalendertags `day` (ISO), einschließlich aller Buchungen dieses Tages. */
export async function cashBalanceAtEndOfDayWithinTx(tx: Tx, orgId: string, ledgerAccountId: string, day: string): Promise<number> {
  const start = planDay(day);
  const next = berlinMidnight(Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10)) + 1);
  if (next.getTime() <= start.getTime()) throw new AccountingError("VALIDATION");
  return cashBalanceBeforeWithinTx(tx, orgId, ledgerAccountId, next);
}

/**
 * Prüft `delta` (Einnahme positiv, Ausgabe negativ) am Berliner Tag `day` gegen den Journalsaldo: kein Tag ab `day` darf
 * negativ werden. Eine Einlage (delta >= 0) verschlechtert nie und ist immer erlaubt.
 */
export async function assertCashRunningWithinTx(tx: Tx, orgId: string, ledgerAccountId: string, day: string, delta: number): Promise<void> {
  if (delta >= 0) return;
  const from = planDay(day);
  const openingCents = await cashBalanceBeforeWithinTx(tx, orgId, ledgerAccountId, from);
  const lines = await tx.journalLine.findMany({
    where: { orgId, ledgerAccountId, entry: { bookingDate: { gte: from } } },
    select: { side: true, amountCents: true, entry: { select: { bookingDate: true } } },
  });
  const deltas: CashDailyDelta[] = lines.map((l) => ({ day: berlinDateKey(l.entry.bookingDate), deltaCents: l.side === "D" ? l.amountCents : -l.amountCents }));
  const r = cashRunningCheck(deltas, day, delta, openingCents);
  if (!r.ok) throw new AccountingError("CASH_NEGATIVE", [`${CASH_DETAIL.DAY_PREFIX}${r.day}`]);
}

/**
 * Bestandsprüfung eines Stornos: Prüftag ist das tatsächliche Storno-Datum (bei geschlossenem Monat der 1. des nächsten
 * offenen Monats, Spec 3.7), nicht der Tag des Originals. `delta` ist die Bewegung des Kassenkontos durch das Storno.
 */
export async function assertCashReversalWithinTx(tx: Tx, orgId: string, ledgerAccountId: string, originalBookingDate: Date, delta: number, now: Date): Promise<void> {
  if (delta >= 0) return;
  const { bookingDate } = await assertBookableWithinTx(tx, orgId, originalBookingDate, "REVERSE", { now });
  await assertCashRunningWithinTx(tx, orgId, ledgerAccountId, berlinDateKey(bookingDate), delta);
}

export interface CashBookSummary {
  id: string;
  name: string;
  accountNumber: number;
  currency: string;
  archived: boolean;
  /** Aktueller Bestand (Journalsaldo des Kassenkontos) in Cent. */
  balanceCents: number;
}

/** Alle Kassenbücher der Firma mit Bestand, nach Name. */
export async function listCashBooks(orgId: string): Promise<CashBookSummary[]> {
  const books = await dbInternal.cashBook.findMany({
    where: { orgId },
    orderBy: { name: "asc" },
    select: { id: true, name: true, currency: true, archived: true, ledgerAccountId: true, ledgerAccount: { select: { number: true } } },
  });
  const out: CashBookSummary[] = [];
  for (const b of books) {
    const far = new Date(Date.UTC(9999, 0, 1));
    out.push({ id: b.id, name: b.name, accountNumber: b.ledgerAccount.number, currency: b.currency, archived: b.archived, balanceCents: await cashBalanceBeforeWithinTx(dbInternal, orgId, b.ledgerAccountId, far) });
  }
  return out;
}

export interface CashRowPart {
  categoryKey: string;
  categoryName: string;
  taxCode: string | null;
  amountCents: number;
}

const splitSchema = z.array(z.object({ categoryKey: z.string(), taxCode: z.string().nullable(), amountCents: z.number().int() }));

/** Teile eines Eintrags: aus der gespeicherten Aufteilung, sonst die eine Kategorie. */
function partsOf(e: { categoryKey: string | null; taxCode: string | null; splitJson: string | null; amountCents: number }, names: ReadonlyMap<string, string>): CashRowPart[] {
  const stored = e.splitJson === null ? null : splitSchema.safeParse(JSON.parse(e.splitJson));
  const parts = stored?.success ? stored.data : e.categoryKey === null ? [] : [{ categoryKey: e.categoryKey, taxCode: e.taxCode, amountCents: e.amountCents }];
  return parts.map((p) => ({ ...p, categoryName: names.get(p.categoryKey) ?? p.categoryKey }));
}

export interface CashBookRowView {
  /** Berliner Buchungstag (ISO). */
  day: string;
  journalEntryId: string;
  /** Journalnummer `Jahr/Nr.`. */
  journalNumber: string;
  /** Laufende Nummer im Kassenbuch; null bei Bewegungen, die nicht über das Kassenbuch laufen (z. B. Barzahlung einer Rechnung). */
  cashNumber: number | null;
  /** CATEGORY | BANK | COUNT_DIFF | REVERSAL; null = nicht über das Kassenbuch erfasst. */
  kind: string | null;
  origin: string;
  text: string;
  inCents: number;
  outCents: number;
  /** Bestand nach dieser Zeile. */
  balanceCents: number;
  receipt: { id: string; number: string | null } | null;
  /** Kategorien des Eintrags (bei einer Aufteilung mehrere), mit Steuerschlüssel und Betrag; leer ohne Kassenbucheintrag. */
  parts: CashRowPart[];
  /** Erfasst von und am (nur Kassenbucheinträge). */
  createdBy: string | null;
  createdAt: Date | null;
  /** Nummer des Eintrags, den dieser Eintrag storniert. */
  reversesNumber: number | null;
  /** Der Tagesendbestand dieses Tages ist negativ (Hinweis, § 146 AO). */
  negativeDay: boolean;
}

export interface CashBookMonthView {
  cashBook: { id: string; name: string; accountNumber: number; archived: boolean };
  year: number;
  month: number;
  openingCents: number;
  closingCents: number;
  rows: CashBookRowView[];
  negativeDays: string[];
  /** Fester Hinweis: kein Kassensystem. */
  notice: string;
}

/** Monatsliste eines Kassenbuchs der Firma (fremde Id -> 404). */
export async function listCashBook(orgId: string, cashBookId: string, period: { year: number; month: number }): Promise<CashBookMonthView> {
  const { year, month } = period;
  if (!Number.isInteger(year) || year < 2000 || year > 2999 || !Number.isInteger(month) || month < 1 || month > 12) throw new AccountingError("VALIDATION");
  if (typeof cashBookId !== "string" || cashBookId.length === 0 || cashBookId.length > 64) throw new NotFoundError(CASH_BOOK_NOT_FOUND);
  const book = await dbInternal.cashBook.findFirst({
    where: { id: cashBookId, orgId },
    select: { id: true, name: true, archived: true, ledgerAccountId: true, ledgerAccount: { select: { number: true } } },
  });
  if (!book) throw new NotFoundError(CASH_BOOK_NOT_FOUND);
  const from = berlinMidnight(year, month, 1);
  const to = month === 12 ? berlinMidnight(year + 1, 1, 1) : berlinMidnight(year, month + 1, 1);
  const openingCents = await cashBalanceBeforeWithinTx(dbInternal, orgId, book.ledgerAccountId, from);
  const lines = await dbInternal.journalLine.findMany({
    where: { orgId, ledgerAccountId: book.ledgerAccountId, entry: { bookingDate: { gte: from, lt: to } } },
    select: {
      side: true,
      amountCents: true,
      lineNo: true,
      entry: {
        select: {
          id: true,
          fiscalYear: true,
          seq: true,
          bookingDate: true,
          text: true,
          origin: true,
          cashEntry: { select: { seq: true, kind: true, categoryKey: true, taxCode: true, splitJson: true, amountCents: true, createdBy: true, createdAt: true, reversesCashEntry: { select: { seq: true } } } },
          incomingBooked: { select: { id: true, number: true } },
        },
      },
    },
  });
  const names = new Map((await dbInternal.bookingCategory.findMany({ where: { orgId }, select: { key: true, name: true } })).map((c) => [c.key, c.name] as const));
  lines.sort((a, b) => a.entry.bookingDate.getTime() - b.entry.bookingDate.getTime() || a.entry.fiscalYear - b.entry.fiscalYear || a.entry.seq - b.entry.seq || a.lineNo - b.lineNo);
  let balance = openingCents;
  const rows: CashBookRowView[] = lines.map((l) => {
    balance += l.side === "D" ? l.amountCents : -l.amountCents;
    return {
      day: berlinDateKey(l.entry.bookingDate),
      journalEntryId: l.entry.id,
      journalNumber: `${l.entry.fiscalYear}/${l.entry.seq}`,
      cashNumber: l.entry.cashEntry?.seq ?? null,
      kind: l.entry.cashEntry?.kind ?? null,
      origin: l.entry.origin,
      text: l.entry.text,
      inCents: l.side === "D" ? l.amountCents : 0,
      outCents: l.side === "C" ? l.amountCents : 0,
      balanceCents: balance,
      receipt: l.entry.incomingBooked ? { id: l.entry.incomingBooked.id, number: l.entry.incomingBooked.number } : null,
      parts: l.entry.cashEntry === null ? [] : partsOf(l.entry.cashEntry, names),
      createdBy: l.entry.cashEntry?.createdBy ?? null,
      createdAt: l.entry.cashEntry?.createdAt ?? null,
      reversesNumber: l.entry.cashEntry?.reversesCashEntry?.seq ?? null,
      negativeDay: false,
    };
  });
  const endOfDay = new Map<string, number>();
  for (const r of rows) endOfDay.set(r.day, r.balanceCents);
  const negativeDays = [...endOfDay.entries()].filter(([, b]) => b < 0).map(([d]) => d);
  const negative = new Set(negativeDays);
  for (const r of rows) r.negativeDay = negative.has(r.day);
  return {
    cashBook: { id: book.id, name: book.name, accountNumber: book.ledgerAccount.number, archived: book.archived },
    year,
    month,
    openingCents,
    closingCents: balance,
    rows,
    negativeDays,
    notice: CASH_BOOK_NOTICE,
  };
}
